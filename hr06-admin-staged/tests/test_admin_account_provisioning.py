from __future__ import annotations

from contextlib import contextmanager
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException

from backend.api.routes.auth import admin_create_account, admin_reset_password, admin_restore_account
from backend.schemas.auth import AdminAccountCreateRequest, AdminPasswordResetRequest
from backend.services.auth_service import AuthService
from backend.services.whitelist_service import WhitelistService


EMAIL = "example-user@bosch.com"
NEW_PASSWORD = "a-distinct-test-password"
USER = {"id": "user-1", "is_active": False, "hash": "old-hash", "role": "user"}


class _Result:
    def __init__(self, row=None):
        self.row = row

    def fetchone(self):
        return self.row


class _AccountStore:
    def __init__(self, user=None, *, fail_whitelist_write=False):
        self.user = dict(user) if user else None
        self.whitelist_enabled = False
        self.fail_whitelist_write = fail_whitelist_write
        self.transactions = []

    @contextmanager
    def connection(self):
        before = (dict(self.user) if self.user else None, self.whitelist_enabled)
        self.transactions.append([])
        try:
            yield self
        except Exception:
            self.user, self.whitelist_enabled = before
            raise

    def execute(self, sql, args):
        sql = " ".join(sql.split())
        self.transactions[-1].append(sql)
        if sql.startswith("INSERT INTO app_users"):
            assert "ON CONFLICT (email) DO NOTHING RETURNING id" in sql
            if self.user:
                return _Result()
            email, _display_name, password_hash, role = args
            assert email == EMAIL
            self.user = {"id": "new-user", "is_active": True, "hash": password_hash, "role": role}
            return _Result({"id": self.user["id"]})
        if sql.startswith("UPDATE app_users"):
            assert "AND is_active = FALSE" in sql
            assert "role" not in sql.partition("WHERE")[0]
            password_hash, email = args
            assert email == EMAIL
            if self.user is None or self.user["is_active"]:
                return _Result()
            self.user.update(hash=password_hash, is_active=True)
            return _Result({"id": self.user["id"]})
        if sql.startswith("SELECT 1 FROM app_users"):
            return _Result({"exists": 1} if self.user else None)
        if sql.startswith("INSERT INTO auth_whitelist"):
            if self.fail_whitelist_write:
                raise RuntimeError("simulated write failure")
            email, enabled, _note = args
            assert email == EMAIL
            self.whitelist_enabled = enabled
            return _Result()
        raise AssertionError(f"Unexpected query: {sql}")


def _auth(store):
    service = AuthService.__new__(AuthService)
    service.repo = store
    service.settings = Mock(auth_admin_email_set=set(), auth_allowed_domain_set={"bosch.com"})
    service.whitelist_service = WhitelistService(store, settings=service.settings)
    service.session_service = Mock()
    service._hash_password = AsyncMock(return_value="new-hash")
    service._audit = Mock()
    service._admin_account = Mock(return_value=object())
    return service


@pytest.mark.asyncio
async def test_create_writes_account_and_whitelist_in_one_transaction():
    store = _AccountStore()
    auth = _auth(store)
    request = object()

    result = await auth.admin_create_account(
        AdminAccountCreateRequest(email=EMAIL.upper(), password=NEW_PASSWORD), request
    )

    assert result is auth._admin_account.return_value
    assert store.user == {"id": "new-user", "is_active": True, "hash": "new-hash", "role": "user"}
    assert store.whitelist_enabled is True
    assert [len(tx) for tx in store.transactions] == [2]
    auth.session_service.delete_user_sessions.assert_not_called()
    auth._audit.assert_called_once_with(EMAIL, "admin_create_account", True, None, request)


@pytest.mark.asyncio
@pytest.mark.parametrize("active", [True, False])
async def test_duplicate_create_leaves_credential_status_and_whitelist_unchanged(active):
    original = {**USER, "is_active": active}
    store = _AccountStore(original)
    auth = _auth(store)

    with pytest.raises(HTTPException) as exc_info:
        await admin_create_account(
            AdminAccountCreateRequest(email=EMAIL, password=NEW_PASSWORD),
            object(),
            _admin=object(),
            auth_service=auth,
        )

    assert exc_info.value.status_code == 409
    assert store.user == original
    assert store.whitelist_enabled is False
    assert [len(tx) for tx in store.transactions] == [1]
    auth.session_service.delete_user_sessions.assert_not_called()
    auth._audit.assert_not_called()


@pytest.mark.asyncio
async def test_restore_updates_only_inactive_account_and_revokes_sessions():
    # Even if the configured administrator list mutates, restore preserves the
    # stored account identity and role, rather than running creation again.
    store = _AccountStore(USER)
    auth = _auth(store)
    auth.settings.auth_admin_email_set = {EMAIL}
    request = object()

    result = await auth.admin_restore_account(
        f" {EMAIL.upper()} ", AdminPasswordResetRequest(password=NEW_PASSWORD), request
    )

    assert result is auth._admin_account.return_value
    assert store.user == {**USER, "is_active": True, "hash": "new-hash"}
    assert store.whitelist_enabled is True
    assert [len(tx) for tx in store.transactions] == [2]
    auth.session_service.delete_user_sessions.assert_called_once_with(USER["id"])
    auth._audit.assert_called_once_with(EMAIL, "admin_restore_account", True, None, request)


@pytest.mark.asyncio
@pytest.mark.parametrize("original,status_code", [({**USER, "is_active": True}, 409), (None, 404)])
async def test_restore_api_refuses_active_or_missing_account(original, status_code):
    store = _AccountStore(original)
    auth = _auth(store)

    with pytest.raises(HTTPException) as exc_info:
        await admin_restore_account(
            EMAIL, AdminPasswordResetRequest(password=NEW_PASSWORD), object(),
            _admin=object(), auth_service=auth,
        )

    assert exc_info.value.status_code == status_code
    assert store.user == original
    assert store.whitelist_enabled is False
    auth.session_service.delete_user_sessions.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("route", [admin_create_account, admin_restore_account, admin_reset_password])
async def test_admin_routes_reject_email_as_password_before_opening_transaction(route):
    store = _AccountStore(USER)
    auth = _auth(store)
    same_password = f" {EMAIL.upper()} "
    if route is admin_create_account:
        args = (AdminAccountCreateRequest(email=EMAIL, password=same_password),)
    else:
        args = (EMAIL, AdminPasswordResetRequest(password=same_password))

    with pytest.raises(HTTPException) as exc_info:
        await route(*args, object(), _admin=object(), auth_service=auth)

    assert exc_info.value.status_code == 400
    assert exc_info.value.detail == "密码不能与登录邮箱相同。"
    auth._hash_password.assert_not_called()
    assert store.transactions == []


@pytest.mark.asyncio
@pytest.mark.parametrize("restoring", [False, True])
async def test_failed_whitelist_write_rolls_back_account_mutation(restoring):
    original = USER if restoring else None
    store = _AccountStore(original, fail_whitelist_write=True)
    auth = _auth(store)

    with pytest.raises(RuntimeError, match="simulated write failure"):
        if restoring:
            await auth.admin_restore_account(
                EMAIL, AdminPasswordResetRequest(password=NEW_PASSWORD), object()
            )
        else:
            await auth.admin_create_account(
                AdminAccountCreateRequest(email=EMAIL, password=NEW_PASSWORD), object()
            )

    assert [len(tx) for tx in store.transactions] == [2]
    assert store.user == original
    assert store.whitelist_enabled is False
    auth.session_service.delete_user_sessions.assert_not_called()
    auth._audit.assert_not_called()
