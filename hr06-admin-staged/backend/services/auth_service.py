from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import datetime, timezone

from fastapi import Request

from backend.config.settings import get_settings
from backend.models.user import AppUser
from backend.repositories.postgres_repository import PostgresRepository
from backend.schemas.auth import (
    AdminAccountCreateRequest,
    AdminAccountAttributesUpdateRequest,
    AdminAccountResponse,
    AdminEmployeeAccessResponse,
    AdminEmployeeAccessUpdateRequest,
    AdminPasswordResetRequest,
    AuthUser,
    AuthUserResponse,
    EmailUpdateRequest,
    LoginRequest,
    PasswordUpdateRequest,
    ProfileUpdateRequest,
    RegisterRequest,
)
from backend.services.auth_session_service import (
    AuthSessionError,
    AuthSessionService,
    MaxActiveSessionsReached,
)
from backend.services.password_service import PasswordPolicyError, PasswordService
from backend.services.rate_limit_service import RateLimitExceeded, RateLimitService
from backend.services.whitelist_service import WhitelistService
from backend.services.employee_access_service import (
    EmployeeAccessService,
)


class InvalidCredentials(RuntimeError):
    pass


class RegistrationFailed(RuntimeError):
    pass


class SessionLimitReached(RuntimeError):
    pass


class ProfileUpdateFailed(RuntimeError):
    pass


class AccountSecurityUpdateFailed(RuntimeError):
    pass


@dataclass(frozen=True)
class LoginResult:
    session_id: str
    user: AuthUserResponse


class AuthService:
    def __init__(
        self,
        repo: PostgresRepository | None = None,
        password_service: PasswordService | None = None,
        whitelist_service: WhitelistService | None = None,
        session_service: AuthSessionService | None = None,
        rate_limit_service: RateLimitService | None = None,
        employee_access_service: EmployeeAccessService | None = None,
    ) -> None:
        self.settings = get_settings()
        self.repo = repo or PostgresRepository()
        self.password_service = password_service or PasswordService()
        self.whitelist_service = whitelist_service or WhitelistService(self.repo)
        self.session_service = session_service or AuthSessionService()
        self.rate_limit_service = rate_limit_service or RateLimitService()
        self.employee_access_service = employee_access_service or EmployeeAccessService(self.repo)
        self._hash_semaphore = asyncio.Semaphore(max(1, self.settings.auth_login_hash_max_concurrency))
        self._dummy_password_hash = self.password_service.hash_password("00000000")

    async def register(self, payload: RegisterRequest, request: Request) -> None:
        try:
            self.rate_limit_service.check_register(ip_address=self._ip_address(request))
            if not self._is_allowed_domain(payload.email):
                raise RegistrationFailed("EMAIL_DOMAIN_NOT_ALLOWED")
            if not self.whitelist_service.is_allowed(payload.email):
                raise RegistrationFailed("NOT_WHITELISTED")
            password_hash = await self._hash_password(payload.password)
            role = "admin" if payload.email in self.settings.auth_admin_email_set else "user"
            with self.repo.connection() as conn:
                row = conn.execute(
                    "SELECT 1 FROM app_users WHERE lower(email::text) = %s",
                    (payload.email,),
                ).fetchone()
                if row:
                    raise RegistrationFailed("ACCOUNT_EXISTS")
                conn.execute(
                    """
                    INSERT INTO app_users (
                        email, display_name, password_hash, auth_provider,
                        role, is_active, is_email_verified
                    )
                    VALUES (%s, %s, %s, 'local', %s, TRUE, TRUE)
                    """,
                    (payload.email, payload.display_name, password_hash, role),
                )
        except (PasswordPolicyError, RateLimitExceeded, RegistrationFailed) as exc:
            # Keep the safe, user-actionable reason.  The API maps these
            # stable codes to localized copy; collapsing every case into
            # REGISTRATION_FAILED made valid domains and password mistakes
            # look like the same infrastructure failure.
            reason = str(exc) or "REGISTRATION_FAILED"
            self._audit(payload.email, "register", False, reason, request)
            raise RegistrationFailed(reason) from exc
        self._audit(payload.email, "register", True, None, request)

    async def login(self, payload: LoginRequest, request: Request) -> LoginResult:
        try:
            self.rate_limit_service.check_login(
                email=payload.email,
                ip_address=self._ip_address(request),
            )
        except RateLimitExceeded as exc:
            self._audit(payload.email, "login", False, "rate_limited", request)
            raise InvalidCredentials("INVALID_CREDENTIALS") from exc

        user = self._get_user_by_email(payload.email)
        if (
            not self._is_allowed_domain(payload.email)
            or not user
            or not user.is_active
            or not self.whitelist_service.is_allowed(payload.email)
        ):
            await self._verify_password(payload.password, self._dummy_password_hash)
            self._audit(payload.email, "login", False, "not_allowed", request)
            raise InvalidCredentials("INVALID_CREDENTIALS")

        if not await self._verify_password(payload.password, user.password_hash):
            self._audit(payload.email, "login", False, "wrong_password", request)
            raise InvalidCredentials("INVALID_CREDENTIALS")

        if self.password_service.needs_rehash(user.password_hash):
            self._update_password_hash(user.id, await self._hash_password(payload.password))

        role = "admin" if user.email in self.settings.auth_admin_email_set else user.role
        access_policy = self.employee_access_service.policy_for_user(user.id, role)
        if role != "admin" and access_policy.is_expired:
            self._audit(payload.email, "login", False, "access_expired", request)
            raise InvalidCredentials("ACCESS_EXPIRED")
        if role != user.role:
            self._update_role(user.id, role)
        auth_user = AuthUser(
            id=user.id,
            email=user.email,
            display_name=user.display_name,
            role=role,
            auth_provider=user.auth_provider,
            department=user.department,
            company=user.company,
        )
        try:
            session_id = self.session_service.create_session(
                auth_user,
                access_expires_at=access_policy.expires_at,
            )
        except MaxActiveSessionsReached as exc:
            self._audit(payload.email, "login", False, "session_limit_reached", request)
            raise SessionLimitReached("MAX_ACTIVE_SESSIONS_REACHED") from exc
        except AuthSessionError as exc:
            self._audit(payload.email, "login", False, "session_store_unavailable", request)
            raise SessionLimitReached("SESSION_STORE_UNAVAILABLE") from exc

        self._mark_login(user.id)
        self._audit(payload.email, "login", True, None, request)
        return LoginResult(
            session_id=session_id,
            user=AuthUserResponse(
                id=user.id,
                email=user.email,
                display_name=user.display_name,
                role=role,
                department=user.department,
                company=user.company,
            ),
        )

    def logout(self, session_id: str) -> None:
        self.session_service.delete_session(session_id)

    def update_profile(
        self,
        user_id: str,
        payload: ProfileUpdateRequest,
        request: Request,
    ) -> AuthUserResponse:
        """Update only the mutable, non-security profile field."""
        with self.repo.connection() as conn:
            row = conn.execute(
                """
                UPDATE app_users
                SET display_name = %s, updated_at = NOW()
                WHERE id = %s AND is_active = TRUE
                RETURNING id::text, email::text, display_name, role, department, company
                """,
                (payload.display_name, user_id),
            ).fetchone()
        if row is None:
            self._audit(None, "profile_update", False, "ACCOUNT_NOT_FOUND", request)
            raise ProfileUpdateFailed("ACCOUNT_NOT_FOUND")

        response = AuthUserResponse(
            id=row["id"],
            email=row["email"],
            display_name=row["display_name"],
            role=row["role"] or "user",
            department=row.get("department"),
            company=row.get("company"),
        )
        self.session_service.update_user_display_name(user_id, payload.display_name)
        self._audit(response.email, "profile_update", True, None, request)
        return response

    async def update_email(
        self,
        user_id: str,
        payload: EmailUpdateRequest,
        request: Request,
    ) -> AuthUserResponse:
        user = self._get_user_by_id(user_id)
        if user is None or not user.is_active:
            raise AccountSecurityUpdateFailed("ACCOUNT_NOT_FOUND")
        if user.auth_provider != "local" or not user.password_hash:
            raise AccountSecurityUpdateFailed("PASSWORD_UPDATE_NOT_SUPPORTED")
        if not await self._verify_password(payload.current_password, user.password_hash):
            self._audit(user.email, "email_update", False, "CURRENT_PASSWORD_INVALID", request)
            raise AccountSecurityUpdateFailed("CURRENT_PASSWORD_INVALID")

        new_email = payload.email
        if new_email == user.email.lower():
            raise AccountSecurityUpdateFailed("EMAIL_UNCHANGED")
        if not self._is_allowed_domain(new_email) or not self.whitelist_service.is_allowed(new_email):
            self._audit(user.email, "email_update", False, "EMAIL_NOT_ALLOWED", request)
            raise AccountSecurityUpdateFailed("EMAIL_NOT_ALLOWED")
        existing = self._get_user_by_email(new_email)
        if existing is not None and existing.id != user.id:
            self._audit(user.email, "email_update", False, "EMAIL_TAKEN", request)
            raise AccountSecurityUpdateFailed("EMAIL_TAKEN")

        with self.repo.connection() as conn:
            row = conn.execute(
                """
                UPDATE app_users
                SET email = %s, updated_at = NOW()
                WHERE id = %s AND is_active = TRUE
                RETURNING id::text, email::text, display_name, role, department, company
                """,
                (new_email, user_id),
            ).fetchone()
        if row is None:
            raise AccountSecurityUpdateFailed("ACCOUNT_NOT_FOUND")

        response = AuthUserResponse(
            id=row["id"],
            email=row["email"],
            display_name=row["display_name"],
            role=row["role"] or "user",
            department=row.get("department"),
            company=row.get("company"),
        )
        self.session_service.update_user_email(user_id, new_email)
        self._audit(new_email, "email_update", True, None, request)
        return response

    async def update_password(
        self,
        user_id: str,
        session_id: str,
        payload: PasswordUpdateRequest,
        request: Request,
    ) -> None:
        user = self._get_user_by_id(user_id)
        if user is None or not user.is_active:
            raise AccountSecurityUpdateFailed("ACCOUNT_NOT_FOUND")
        if user.auth_provider != "local" or not user.password_hash:
            raise AccountSecurityUpdateFailed("PASSWORD_UPDATE_NOT_SUPPORTED")
        if not await self._verify_password(payload.current_password, user.password_hash):
            self._audit(user.email, "password_update", False, "CURRENT_PASSWORD_INVALID", request)
            raise AccountSecurityUpdateFailed("CURRENT_PASSWORD_INVALID")
        if payload.current_password == payload.new_password:
            raise AccountSecurityUpdateFailed("PASSWORD_UNCHANGED")
        try:
            password_hash = await self._hash_password(payload.new_password)
        except PasswordPolicyError as exc:
            self._audit(user.email, "password_update", False, "INVALID_PASSWORD", request)
            raise AccountSecurityUpdateFailed("INVALID_PASSWORD") from exc

        with self.repo.connection() as conn:
            row = conn.execute(
                """
                UPDATE app_users
                SET password_hash = %s, updated_at = NOW()
                WHERE id = %s AND is_active = TRUE
                RETURNING id
                """,
                (password_hash, user_id),
            ).fetchone()
        if row is None:
            raise AccountSecurityUpdateFailed("ACCOUNT_NOT_FOUND")

        # Keep the request that performed the change alive, but invalidate
        # every other session so the old credential cannot keep stale access.
        self.session_service.delete_user_sessions(user_id, except_session_id=session_id)
        self._audit(user.email, "password_update", True, None, request)

    def list_admin_accounts(self) -> list[AdminAccountResponse]:
        result: list[AdminAccountResponse] = []
        for row in self.whitelist_service.list_accounts():
            account = AdminAccountResponse.model_validate(row)
            policy = self.employee_access_service.admin_policy(account.email)
            result.append(
                account.model_copy(update={
                    "employee_scope_mode": policy.mode,
                    "employee_scope_count": None if policy.is_unrestricted else len(policy.employee_ids),
                    "permissions": sorted(policy.permissions),
                    "expires_at": policy.expires_at,
                })
            )
        return result

    def admin_get_employee_access(self, email: str) -> AdminEmployeeAccessResponse:
        policy = self.employee_access_service.admin_policy(email)
        return AdminEmployeeAccessResponse(
            email=email.strip().lower(),
            scope_mode=policy.mode,
            employee_ids=sorted(policy.employee_ids),
            permissions=sorted(policy.permissions),
            expires_at=policy.expires_at,
        )

    def admin_update_employee_access(
        self,
        email: str,
        payload: AdminEmployeeAccessUpdateRequest,
        request: Request,
    ) -> AdminEmployeeAccessResponse:
        user_id, policy = self.employee_access_service.update_for_email(
            email,
            scope_mode=payload.scope_mode,
            employee_ids=payload.employee_ids,
            permissions=payload.permissions,
            expires_at=payload.expires_at,
        )
        self.session_service.delete_user_sessions(user_id)
        normalized = email.strip().lower()
        self._audit(normalized, "admin_update_employee_access", True, None, request)
        return AdminEmployeeAccessResponse(
            email=normalized,
            scope_mode=policy.mode,
            employee_ids=sorted(policy.employee_ids),
            permissions=sorted(policy.permissions),
            expires_at=policy.expires_at,
        )

    def admin_update_attributes(
        self,
        email: str,
        payload: AdminAccountAttributesUpdateRequest,
        request: Request,
    ) -> AdminAccountResponse:
        normalized = email.strip().lower()
        with self.repo.connection() as conn:
            row = conn.execute(
                """
                UPDATE app_users
                SET department = %s, company = %s, updated_at = NOW()
                WHERE lower(email::text) = %s
                RETURNING id::text
                """,
                (payload.department, payload.company, normalized),
            ).fetchone()
        if row is None:
            raise RegistrationFailed("ACCOUNT_NOT_FOUND")
        self.session_service.delete_user_sessions(row["id"])
        self._audit(normalized, "admin_update_attributes", True, None, request)
        return self._admin_account(normalized)

    async def admin_create_account(
        self,
        payload: AdminAccountCreateRequest,
        request: Request,
    ) -> AdminAccountResponse:
        if not self._is_allowed_domain(payload.email):
            raise RegistrationFailed("EMAIL_DOMAIN_NOT_ALLOWED")
        password_hash = await self._hash_admin_password(payload.email, payload.password)
        role = "admin" if payload.email in self.settings.auth_admin_email_set else "user"
        with self.repo.connection() as conn:
            created = conn.execute(
                """
                INSERT INTO app_users (
                    email, display_name, password_hash, auth_provider,
                    role, is_active, is_email_verified
                )
                VALUES (%s, %s, %s, 'local', %s, TRUE, TRUE)
                ON CONFLICT (email) DO NOTHING
                RETURNING id
                """,
                (payload.email, payload.display_name, password_hash, role),
            ).fetchone()
            if created is None:
                raise RegistrationFailed("ACCOUNT_EXISTS")
            self.whitelist_service.set_allowed_on_connection(conn, payload.email, True)
        self._audit(payload.email, "admin_create_account", True, None, request)
        return self._admin_account(payload.email)

    async def admin_restore_account(
        self,
        email: str,
        payload: AdminPasswordResetRequest,
        request: Request,
    ) -> AdminAccountResponse:
        normalized = email.strip().lower()
        if not self._is_allowed_domain(normalized):
            raise RegistrationFailed("EMAIL_DOMAIN_NOT_ALLOWED")
        password_hash = await self._hash_admin_password(normalized, payload.password)
        with self.repo.connection() as conn:
            row = conn.execute(
                """
                UPDATE app_users
                SET password_hash = %s, is_active = TRUE, updated_at = NOW()
                WHERE lower(email::text) = %s AND is_active = FALSE
                RETURNING id::text
                """,
                (password_hash, normalized),
            ).fetchone()
            if row is None:
                exists = conn.execute(
                    "SELECT 1 FROM app_users WHERE lower(email::text) = %s",
                    (normalized,),
                ).fetchone()
                raise RegistrationFailed(
                    "ACCOUNT_ALREADY_ACTIVE" if exists else "ACCOUNT_NOT_FOUND"
                )
            self.whitelist_service.set_allowed_on_connection(conn, normalized, True)
        self.session_service.delete_user_sessions(row["id"])
        self._audit(normalized, "admin_restore_account", True, None, request)
        return self._admin_account(normalized)

    async def _hash_admin_password(self, normalized_email: str, password: str) -> str:
        if password.strip().lower() == normalized_email:
            raise RegistrationFailed("PASSWORD_MATCHES_EMAIL")
        try:
            return await self._hash_password(password)
        except PasswordPolicyError as exc:
            raise RegistrationFailed("INVALID_PASSWORD") from exc

    async def admin_reset_password(
        self,
        email: str,
        payload: AdminPasswordResetRequest,
        request: Request,
    ) -> AdminAccountResponse:
        normalized = email.strip().lower()
        password_hash = await self._hash_admin_password(normalized, payload.password)
        with self.repo.connection() as conn:
            row = conn.execute(
                """
                UPDATE app_users
                SET password_hash = %s, updated_at = NOW()
                WHERE lower(email::text) = %s
                RETURNING id::text
                """,
                (password_hash, normalized),
            ).fetchone()
        if row is None:
            raise RegistrationFailed("ACCOUNT_NOT_FOUND")
        self.session_service.delete_user_sessions(row["id"])
        self._audit(normalized, "admin_reset_password", True, None, request)
        return self._admin_account(normalized)

    def admin_set_whitelist(
        self,
        email: str,
        enabled: bool,
        request: Request,
    ) -> AdminAccountResponse:
        normalized = email.strip().lower()
        if not self._is_allowed_domain(normalized):
            raise RegistrationFailed("EMAIL_DOMAIN_NOT_ALLOWED")
        user = self._get_user_by_email(normalized)
        if not enabled and self._is_protected_admin(normalized, user):
            raise RegistrationFailed("ADMIN_WHITELIST_REQUIRED")
        self.whitelist_service.set_allowed(normalized, enabled)
        if not enabled and user:
            self.session_service.delete_user_sessions(user.id)
        self._audit(normalized, "admin_update_whitelist", True, None, request)
        return self._admin_account(normalized)

    def admin_delete_account(self, email: str, request: Request) -> None:
        normalized = email.strip().lower()
        user = self._get_user_by_email(normalized)
        if self._is_protected_admin(normalized, user):
            raise RegistrationFailed("ADMIN_ACCOUNT_REQUIRED")
        with self.repo.connection() as conn:
            whitelist = conn.execute(
                "SELECT 1 FROM auth_whitelist WHERE lower(email::text) = %s",
                (normalized,),
            ).fetchone()
            if whitelist is None and user is None:
                raise RegistrationFailed("ACCOUNT_NOT_FOUND")
            conn.execute(
                "DELETE FROM auth_whitelist WHERE lower(email::text) = %s",
                (normalized,),
            )
            conn.execute(
                """
                UPDATE app_users
                SET is_active = FALSE, updated_at = NOW()
                WHERE lower(email::text) = %s
                """,
                (normalized,),
            )
        if user:
            self.session_service.delete_user_sessions(user.id)
        self._audit(normalized, "admin_delete_account", True, None, request)

    def _admin_account(self, email: str) -> AdminAccountResponse:
        normalized = email.strip().lower()
        row = next(
            (
                item
                for item in self.whitelist_service.list_accounts()
                if item["email"].lower() == normalized
            ),
            None,
        )
        if row is None:
            raise RegistrationFailed("ACCOUNT_NOT_FOUND")
        account = AdminAccountResponse.model_validate(row)
        policy = self.employee_access_service.admin_policy(account.email)
        return account.model_copy(update={
            "employee_scope_mode": policy.mode,
            "employee_scope_count": None if policy.is_unrestricted else len(policy.employee_ids),
            "permissions": sorted(policy.permissions),
            "expires_at": policy.expires_at,
        })

    def _get_user_by_email(self, email: str) -> AppUser | None:
        with self.repo.connection() as conn:
            row = conn.execute(
                """
                SELECT id::text, email::text, display_name, password_hash,
                       auth_provider, provider_subject, role, is_active,
                       is_email_verified, department, company
                FROM app_users
                WHERE lower(email::text) = %s
                """,
                (email.strip().lower(),),
            ).fetchone()
        return AppUser(**row) if row else None

    def _get_user_by_id(self, user_id: str) -> AppUser | None:
        with self.repo.connection() as conn:
            row = conn.execute(
                """
                SELECT id::text, email::text, display_name, password_hash,
                       auth_provider, provider_subject, role, is_active,
                       is_email_verified, department, company
                FROM app_users
                WHERE id = %s
                """,
                (user_id,),
            ).fetchone()
        return AppUser(**row) if row else None

    def _update_password_hash(self, user_id: str, password_hash: str) -> None:
        with self.repo.connection() as conn:
            conn.execute(
                "UPDATE app_users SET password_hash = %s, updated_at = NOW() WHERE id = %s",
                (password_hash, user_id),
            )

    def _update_role(self, user_id: str, role: str) -> None:
        with self.repo.connection() as conn:
            conn.execute(
                "UPDATE app_users SET role = %s, updated_at = NOW() WHERE id = %s",
                (role, user_id),
            )

    def _mark_login(self, user_id: str) -> None:
        with self.repo.connection() as conn:
            conn.execute(
                "UPDATE app_users SET last_login_at = NOW(), updated_at = NOW() WHERE id = %s",
                (user_id,),
            )

    async def _hash_password(self, password: str) -> str:
        async with self._hash_semaphore:
            return await asyncio.to_thread(self.password_service.hash_password, password)

    async def _verify_password(self, password: str, password_hash: str | None) -> bool:
        async with self._hash_semaphore:
            return await asyncio.to_thread(
                self.password_service.verify_password,
                password,
                password_hash,
            )

    def _is_allowed_domain(self, email: str) -> bool:
        domain = email.strip().lower().partition("@")[2]
        allowed = self.settings.auth_allowed_domain_set
        # Match the configured mailbox domains exactly.  An empty allowlist
        # must fail closed instead of accidentally accepting every domain.
        return bool(domain) and domain in allowed

    def _is_protected_admin(self, email: str, user: AppUser | None) -> bool:
        return email in self.settings.auth_admin_email_set or bool(user and user.role == "admin")

    def _audit(
        self,
        email: str | None,
        event_type: str,
        success: bool,
        reason: str | None,
        request: Request,
    ) -> None:
        try:
            with self.repo.connection() as conn:
                conn.execute(
                    """
                    INSERT INTO auth_audit_log (
                        email, event_type, success, reason,
                        ip_address, user_agent, created_at
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        email.strip().lower() if email else None,
                        event_type,
                        success,
                        reason,
                        self._ip_address(request),
                        request.headers.get("user-agent"),
                        datetime.now(timezone.utc),
                    ),
                )
        except Exception:
            return

    @staticmethod
    def _ip_address(request: Request) -> str:
        forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
        if forwarded:
            return forwarded
        return request.client.host if request.client else "0.0.0.0"
