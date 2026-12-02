from __future__ import annotations

import logging
from functools import lru_cache

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status

from backend.config.settings import Settings, get_settings
from backend.core.auth_dependency import get_current_session, require_admin_session
from backend.schemas.auth import (
    AdminAccountCreateRequest,
    AdminAccountAttributesUpdateRequest,
    AdminAccountResponse,
    AdminAccountsResponse,
    AdminEmployeeAccessResponse,
    AdminEmployeeAccessUpdateRequest,
    AdminPasswordResetRequest,
    AdminWhitelistUpdateRequest,
    AuthMeResponse,
    AuthSuccessResponse,
    EmailUpdateRequest,
    LoginRequest,
    PasswordUpdateRequest,
    ProfileUpdateRequest,
    RegisterRequest,
)
from backend.services.auth_service import (
    AuthService,
    AccountSecurityUpdateFailed,
    InvalidCredentials,
    RegistrationFailed,
    ProfileUpdateFailed,
    SessionLimitReached,
)
from backend.services.employee_access_service import (
    PERMISSION_CATALOG,
    EmployeeAccessPolicyUnavailable,
)
from backend.services.auth_session_service import AuthSession

router = APIRouter(prefix="/auth", tags=["auth"])
logger = logging.getLogger(__name__)


_REGISTRATION_ERROR_MESSAGES = {
    "EMAIL_DOMAIN_NOT_ALLOWED": "该邮箱域名不在本实例的允许范围内，请核对邮箱后缀。",
    "NOT_WHITELISTED": "该邮箱尚未加入白名单，请联系管理员添加后再注册。",
    "ACCOUNT_EXISTS": "该邮箱已有账号。请在账号列表重置密码，或恢复已停用的账号。",
    "ACCOUNT_ALREADY_ACTIVE": "该账号仍处于启用状态；如需更改密码，请使用重置密码。",
    "ACCOUNT_NOT_FOUND": "账号不存在。",
    "PASSWORD_TOO_SHORT": "密码需为至少 8 位数字，或至少 15 位字符。",
    "PASSWORD_TOO_LONG": "密码长度不能超过 128 个字符。",
    "INVALID_PASSWORD": "密码需为至少 8 位数字，或至少 15 位字符。",
    "PASSWORD_MATCHES_EMAIL": "密码不能与登录邮箱相同。",
    "RATE_LIMITED": "注册请求次数过多，请稍后再试。",
}


def _registration_error_message(exc: RegistrationFailed) -> str:
    """Return safe, actionable copy without exposing database details."""
    reason = str(exc).strip()
    return _REGISTRATION_ERROR_MESSAGES.get(
        reason,
        "账号创建暂时失败，服务器未能完成写入，请稍后重试；如果仍然失败，请联系管理员并提供失败时间。",
    )


@lru_cache(maxsize=1)
def get_auth_service() -> AuthService:
    return AuthService()


@router.post("/register", response_model=AuthSuccessResponse)
async def register(
    payload: RegisterRequest,
    request: Request,
    auth_service: AuthService = Depends(get_auth_service),
) -> AuthSuccessResponse:
    del payload, request, auth_service
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="账号由管理员创建，请联系管理员获取登录账号。",
    )


@router.post("/login", response_model=AuthSuccessResponse)
async def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    settings: Settings = Depends(get_settings),
    auth_service: AuthService = Depends(get_auth_service),
) -> AuthSuccessResponse:
    try:
        result = await auth_service.login(payload, request)
    except SessionLimitReached as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="登录服务暂时不可用，请稍后重试。",
        ) from exc
    except InvalidCredentials as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="邮箱或密码错误，或账号暂不可用。",
        ) from exc
    response.set_cookie(
        key=settings.auth_cookie_name,
        value=result.session_id,
        httponly=True,
        secure=settings.auth_cookie_secure,
        samesite=settings.auth_cookie_samesite,
        max_age=settings.auth_session_absolute_timeout_seconds,
        path="/",
    )
    return AuthSuccessResponse(success=True, user=result.user)


@router.get("/me", response_model=AuthMeResponse)
async def me(
    current_session: AuthSession = Depends(get_current_session),
) -> AuthMeResponse:
    return AuthMeResponse(authenticated=True, user=current_session.user)


@router.patch("/me", response_model=AuthSuccessResponse)
async def update_me(
    payload: ProfileUpdateRequest,
    request: Request,
    current_session: AuthSession = Depends(get_current_session),
    auth_service: AuthService = Depends(get_auth_service),
) -> AuthSuccessResponse:
    if current_session.role == "guest" or current_session.user_id in {"", "auth-disabled"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="只有已登录账号可以修改个人资料。",
        )
    try:
        user = auth_service.update_profile(current_session.user_id, payload, request)
    except ProfileUpdateFailed as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="账号不存在或已停用。",
        ) from exc
    return AuthSuccessResponse(success=True, user=user, message="个人资料已更新。")


def _security_update_error(exc: AccountSecurityUpdateFailed) -> HTTPException:
    detail_by_reason = {
        "ACCOUNT_NOT_FOUND": "账号不存在或已停用。",
        "CURRENT_PASSWORD_INVALID": "当前密码不正确。",
        "EMAIL_NOT_ALLOWED": "邮箱必须使用已允许的 Bosch 邮箱地址。",
        "EMAIL_TAKEN": "该邮箱已经被其他账号使用。",
        "EMAIL_UNCHANGED": "新邮箱与当前邮箱相同。",
        "INVALID_PASSWORD": "新密码需为至少 8 位数字，或至少 15 位字符。",
        "PASSWORD_UNCHANGED": "新密码不能与当前密码相同。",
        "PASSWORD_UPDATE_NOT_SUPPORTED": "当前账号类型不支持修改本地密码。",
    }
    status_code = status.HTTP_409_CONFLICT if str(exc) == "EMAIL_TAKEN" else status.HTTP_400_BAD_REQUEST
    return HTTPException(
        status_code=status_code,
        detail=detail_by_reason.get(str(exc), "账号安全信息更新失败，请稍后重试。"),
    )

@router.patch("/me/email", response_model=AuthSuccessResponse)
async def update_me_email(
    payload: EmailUpdateRequest,
    request: Request,
    current_session: AuthSession = Depends(get_current_session),
    auth_service: AuthService = Depends(get_auth_service),
) -> AuthSuccessResponse:
    if current_session.role == "guest" or current_session.user_id in {"", "auth-disabled"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="只有已登录账号可以修改邮箱。",
        )
    try:
        user = await auth_service.update_email(current_session.user_id, payload, request)
    except AccountSecurityUpdateFailed as exc:
        raise _security_update_error(exc) from exc
    return AuthSuccessResponse(success=True, user=user, message="邮箱已更新。")


@router.patch("/me/password", response_model=AuthSuccessResponse)
async def update_me_password(
    payload: PasswordUpdateRequest,
    request: Request,
    current_session: AuthSession = Depends(get_current_session),
    auth_service: AuthService = Depends(get_auth_service),
) -> AuthSuccessResponse:
    if current_session.role == "guest" or current_session.user_id in {"", "auth-disabled"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="只有已登录账号可以修改密码。",
        )
    try:
        await auth_service.update_password(
            current_session.user_id,
            current_session.session_id,
            payload,
            request,
        )
    except AccountSecurityUpdateFailed as exc:
        raise _security_update_error(exc) from exc
    return AuthSuccessResponse(success=True, message="密码已更新。")


@router.post("/logout", response_model=AuthSuccessResponse)
async def logout(
    response: Response,
    settings: Settings = Depends(get_settings),
    auth_service: AuthService = Depends(get_auth_service),
    current_session: AuthSession = Depends(get_current_session),
) -> AuthSuccessResponse:
    auth_service.logout(current_session.session_id)
    response.delete_cookie(
        settings.auth_cookie_name,
        path="/",
        secure=settings.auth_cookie_secure,
        samesite=settings.auth_cookie_samesite,
    )
    return AuthSuccessResponse(success=True)


@router.get("/admin/accounts", response_model=AdminAccountsResponse)
async def admin_accounts(
    _admin: AuthSession = Depends(require_admin_session),
    auth_service: AuthService = Depends(get_auth_service),
) -> AdminAccountsResponse:
    try:
        return AdminAccountsResponse(items=auth_service.list_admin_accounts())
    except Exception as exc:  # noqa: BLE001
        # Keep database/migration details in server logs only.  The previous
        # unhandled exception became a generic browser message, leaving
        # administrators unable to tell that the auth schema was unavailable.
        logger.exception("Failed to load administrator allowlist")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="白名单账号服务暂不可用，数据库或迁移尚未就绪，请稍后重试。",
        ) from exc


@router.patch("/admin/accounts/{email}/attributes", response_model=AdminAccountResponse)
async def update_admin_account_attributes(
    email: str,
    payload: AdminAccountAttributesUpdateRequest,
    request: Request,
    _admin: AuthSession = Depends(require_admin_session),
    auth_service: AuthService = Depends(get_auth_service),
) -> AdminAccountResponse:
    try:
        return auth_service.admin_update_attributes(email, payload, request)
    except RegistrationFailed as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@router.get("/admin/accounts/{email}/employee-access", response_model=AdminEmployeeAccessResponse)
async def admin_get_employee_access(
    email: str,
    _admin: AuthSession = Depends(require_admin_session),
    auth_service: AuthService = Depends(get_auth_service),
) -> AdminEmployeeAccessResponse:
    try:
        return auth_service.admin_get_employee_access(email)
    except KeyError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="账号不存在。") from exc
    except EmployeeAccessPolicyUnavailable as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="员工权限服务暂不可用，请稍后重试。",
        ) from exc


@router.put("/admin/accounts/{email}/employee-access", response_model=AdminEmployeeAccessResponse)
async def admin_update_employee_access(
    email: str,
    payload: AdminEmployeeAccessUpdateRequest,
    request: Request,
    _admin: AuthSession = Depends(require_admin_session),
    auth_service: AuthService = Depends(get_auth_service),
) -> AdminEmployeeAccessResponse:
    try:
        return auth_service.admin_update_employee_access(email, payload, request)
    except KeyError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="账号不存在。") from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc


@router.get("/admin/permission-catalog")
async def admin_permission_catalog(
    _admin: AuthSession = Depends(require_admin_session),
) -> dict[str, object]:
    return {"items": list(PERMISSION_CATALOG)}


@router.post("/admin/accounts", response_model=AdminAccountResponse)
async def admin_create_account(
    payload: AdminAccountCreateRequest,
    request: Request,
    _admin: AuthSession = Depends(require_admin_session),
    auth_service: AuthService = Depends(get_auth_service),
) -> AdminAccountResponse:
    try:
        return await auth_service.admin_create_account(payload, request)
    except RegistrationFailed as exc:
        raise HTTPException(
            status_code=(
                status.HTTP_409_CONFLICT
                if str(exc) == "ACCOUNT_EXISTS"
                else status.HTTP_400_BAD_REQUEST
            ),
            detail=_registration_error_message(exc),
        ) from exc


@router.post(
    "/admin/accounts/{email}/restore",
    response_model=AdminAccountResponse,
)
async def admin_restore_account(
    email: str,
    payload: AdminPasswordResetRequest,
    request: Request,
    _admin: AuthSession = Depends(require_admin_session),
    auth_service: AuthService = Depends(get_auth_service),
) -> AdminAccountResponse:
    try:
        return await auth_service.admin_restore_account(email, payload, request)
    except RegistrationFailed as exc:
        error_status = {
            "ACCOUNT_NOT_FOUND": status.HTTP_404_NOT_FOUND,
            "ACCOUNT_ALREADY_ACTIVE": status.HTTP_409_CONFLICT,
        }.get(str(exc), status.HTTP_400_BAD_REQUEST)
        raise HTTPException(
            status_code=error_status,
            detail=_registration_error_message(exc),
        ) from exc


@router.patch(
    "/admin/accounts/{email}/password",
    response_model=AdminAccountResponse,
)
async def admin_reset_password(
    email: str,
    payload: AdminPasswordResetRequest,
    request: Request,
    _admin: AuthSession = Depends(require_admin_session),
    auth_service: AuthService = Depends(get_auth_service),
) -> AdminAccountResponse:
    try:
        return await auth_service.admin_reset_password(email, payload, request)
    except RegistrationFailed as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=_registration_error_message(exc),
        ) from exc


@router.delete(
    "/admin/accounts/{email}",
    response_model=AuthSuccessResponse,
)
async def admin_delete_account(
    email: str,
    request: Request,
    _admin: AuthSession = Depends(require_admin_session),
    auth_service: AuthService = Depends(get_auth_service),
) -> AuthSuccessResponse:
    try:
        auth_service.admin_delete_account(email, request)
    except RegistrationFailed as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="无法删除该账号。",
        ) from exc
    return AuthSuccessResponse(success=True, message="白名单授权已删除，账号已停用。")


@router.put("/admin/whitelist", response_model=AdminAccountResponse)
async def admin_update_whitelist(
    payload: AdminWhitelistUpdateRequest,
    request: Request,
    _admin: AuthSession = Depends(require_admin_session),
    auth_service: AuthService = Depends(get_auth_service),
) -> AdminAccountResponse:
    try:
        return auth_service.admin_set_whitelist(
            payload.email,
            payload.enabled,
            request,
        )
    except RegistrationFailed as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="无法更新该白名单账号。",
        ) from exc
