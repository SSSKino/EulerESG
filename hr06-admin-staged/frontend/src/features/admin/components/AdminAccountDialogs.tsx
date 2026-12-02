import { useAdminPageContext } from './AdminPageContext';
import { AlertTriangle, Eye, EyeOff, KeyRound, LoaderCircle, Search, Trash2, X } from 'lucide-react';

export default function AdminAccountDialogs() {
  const { translate, translatedTemplate, busy, activeAccountAction, passwordDialog, passwordDialogRef,
    closePasswordDialog, submitAccountPassword, resetPassword, setResetPassword, resetPasswordVisible,
    setResetPasswordVisible, resetConfirmPassword, setResetConfirmPassword, passwordDialogErrorMessage,
    employeeAccessTarget, employeeAccessSaving, setEmployeeAccessTarget, employeeAccessMode,
    setEmployeeAccessMode, employeeAccessExpiresAt, setEmployeeAccessExpiresAt, employeeAccessIds,
    employeeAccessSearch, setEmployeeAccessSearch, employeeAccessAllVisibleSelected,
    setEmployeeAccessIds, passwordInputRef,
    employeeAccessVisibleIds, employeeAccessOptions, employeeAccessLoading, employeeAccessReady,
    employeeAccessLoadError, refetchEmployeeAccess, saveEmployeeAccess,
    employeeCatalogLoading, employeeCatalogResult, employeeAccessError, deleteTarget, closeDeleteDialog,
    deleteDialogRef, deleteDialogErrorMessage, deleteAccount, deleteCancelRef } = useAdminPageContext();

  return (
    <>
{passwordDialog && (
  <div
    className="modal-backdrop"
    onMouseDown={(event) => {
      if (event.target === event.currentTarget && !busy) closePasswordDialog();
    }}
  >
    <form
      ref={passwordDialogRef}
      className="admin-reset-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-reset-title"
      tabIndex={-1}
      onSubmit={submitAccountPassword}
    >
      <div className="modal-title-row">
        <h2 id="admin-reset-title">
          {passwordDialog.mode === 'restore'
            ? translate('恢复账号', 'Restore account')
            : translate('重置密码', 'Reset password')}
        </h2>
        <button
          className="icon-button"
          type="button"
          onClick={closePasswordDialog}
          disabled={busy}
          title={translate('关闭', 'Close')}
          aria-label={translate('关闭', 'Close')}
        >
          <X size={18} />
        </button>
      </div>
      <p>
        {passwordDialog.account.email}
        {passwordDialog.mode === 'restore' && (
          <><br />{translate(
            '设置新密码后，白名单和账号将重新启用。原有使用期限不变。',
            'Setting a new password will re-enable the allowlist entry and account. The access expiry does not change.',
          )}</>
        )}
      </p>
      <label>
        <span>{translate('新密码', 'New password')}</span>
        <div className="password-field">
          <input
            ref={passwordInputRef}
            type={resetPasswordVisible ? 'text' : 'password'}
            value={resetPassword}
            onChange={(event) => setResetPassword(event.target.value)}
            autoComplete="new-password"
            aria-describedby="admin-reset-password-requirement"
            required
          />
          <button
            type="button"
                  onClick={() => setResetPasswordVisible((visible: boolean) => !visible)}
            title={resetPasswordVisible
              ? translate('隐藏密码', 'Hide password')
              : translate('显示密码', 'Show password')}
            aria-label={resetPasswordVisible
              ? translate('隐藏密码', 'Hide password')
              : translate('显示密码', 'Show password')}
          >
            {resetPasswordVisible
              ? <EyeOff size={18} aria-hidden="true" />
              : <Eye size={18} aria-hidden="true" />}
          </button>
        </div>
        <small id="admin-reset-password-requirement">{translate(
          '至少 8 位数字，或至少 15 位字符',
          'At least 8 digits or at least 15 characters',
        )}</small>
      </label>
      <label>
        <span>{translate('确认新密码', 'Confirm new password')}</span>
        <input
          type={resetPasswordVisible ? 'text' : 'password'}
          value={resetConfirmPassword}
          onChange={(event) => setResetConfirmPassword(event.target.value)}
          autoComplete="new-password"
          aria-invalid={resetConfirmPassword.length > 0
            && resetPassword !== resetConfirmPassword}
          required
        />
      </label>
      {passwordDialogErrorMessage && (
        <div className="auth-error" role="alert">{passwordDialogErrorMessage}</div>
      )}
      <div className="dialog-actions">
        <button
          className="btn btn-secondary"
          type="button"
          onClick={closePasswordDialog}
          disabled={busy}
        >
          {translate('取消', 'Cancel')}
        </button>
        <button className="btn btn-primary" type="submit" disabled={busy}>
          {activeAccountAction === `${passwordDialog.mode}:${passwordDialog.account.email}`
            ? <LoaderCircle className="admin-loading-icon" size={17} aria-hidden="true" />
            : <KeyRound size={17} aria-hidden="true" />}
          {activeAccountAction === `${passwordDialog.mode}:${passwordDialog.account.email}`
            ? passwordDialog.mode === 'restore'
              ? translate('正在恢复', 'Restoring')
              : translate('正在重置', 'Resetting')
            : passwordDialog.mode === 'restore'
              ? translate('确认恢复', 'Restore account')
              : translate('确认重置', 'Reset password')}
        </button>
      </div>
    </form>
  </div>
)}

{employeeAccessTarget && (
  <div
    className="modal-backdrop"
    onMouseDown={(event) => {
      if (event.target === event.currentTarget && !employeeAccessSaving) setEmployeeAccessTarget(null);
    }}
  >
    <section
      className="admin-employee-access-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-employee-access-title"
      aria-busy={employeeAccessLoading || employeeAccessSaving}
    >
      <div className="modal-title-row">
        <div>
          <h2 id="admin-employee-access-title">{translate('账号使用权限与预演范围', 'Account access and rehearsal scope')}</h2>
          <p>{employeeAccessTarget.display_name || employeeAccessTarget.email} · {employeeAccessTarget.email}</p>
        </div>
        <button
          className="icon-button"
          type="button"
          onClick={() => setEmployeeAccessTarget(null)}
          disabled={employeeAccessSaving}
          aria-label={translate('关闭', 'Close')}
        ><X size={18} /></button>
      </div>
      {employeeAccessLoadError ? (
        <div className="auth-error" role="alert">
          {translate('无法读取此账号的权限，未加载成功前不能修改。', 'Unable to load access for this account. Changes are unavailable until access is loaded.')}
          <button
            className="btn btn-secondary"
            type="button"
            disabled={employeeAccessLoading}
            onClick={() => void refetchEmployeeAccess()}
          >
            {translate('重试', 'Retry')}
          </button>
        </div>
      ) : !employeeAccessReady && (
        <p role="status">{translate('正在读取该账号的权限…', 'Loading access for this account…')}</p>
      )}
      {employeeAccessReady && (<>
      <div className="admin-employee-access-scope">
        <strong>{translate('员工范围', 'Employee scope')}</strong>
        <label><input type="radio" name="employee-scope-mode" checked={employeeAccessMode === 'all'} onChange={() => setEmployeeAccessMode('all')} /> {translate('全部员工', 'All employees')}</label>
        <label><input type="radio" name="employee-scope-mode" checked={employeeAccessMode === 'allowlist'} onChange={() => setEmployeeAccessMode('allowlist')} /> {translate('指定员工', 'Selected employees')}</label>
        <label><input type="radio" name="employee-scope-mode" checked={employeeAccessMode === 'none'} onChange={() => setEmployeeAccessMode('none')} /> {translate('暂不允许', 'No employees')}</label>
      </div>
      <div className="admin-access-expiry-field">
        <label htmlFor="admin-employee-access-expires-at">
          <strong>{translate('账号使用权限有效期', 'Account access expiry')}</strong>
          <span>{translate('留空表示永久有效；到期后该账号将无法登录或使用受保护功能。', 'Leave empty for permanent access. The account cannot sign in or use protected features after expiry.')}</span>
        </label>
        <input
          id="admin-employee-access-expires-at"
          type="datetime-local"
          value={employeeAccessExpiresAt}
          onChange={(event) => setEmployeeAccessExpiresAt(event.target.value)}
          aria-describedby="admin-employee-access-expires-help"
          disabled={employeeAccessSaving}
        />
        <small id="admin-employee-access-expires-help">
          {employeeAccessExpiresAt
            ? translate('按你的本地时区设置，保存时会转换为 UTC。', 'The value uses your local time zone and is stored as UTC.')
            : translate('当前设置：永久有效。', 'Current setting: no expiry.')}
        </small>
      </div>
      {employeeAccessMode === 'allowlist' && (
        <>
          <div className="admin-employee-access-picker-header">
            <strong>{translate('可预演员工', 'Rehearsal employees')}</strong>
            <span>{translatedTemplate(
              translate,
              '已选择 {count} 人',
              '{count} selected',
              { count: employeeAccessIds.length },
            )}</span>
          </div>
          <label className="admin-employee-access-search">
            <Search size={16} aria-hidden="true" />
            <span className="sr-only">{translate('搜索员工', 'Search employees')}</span>
            <input
              type="search"
              value={employeeAccessSearch}
              onChange={(event) => setEmployeeAccessSearch(event.target.value)}
              placeholder={translate('搜索姓名、工号或部门', 'Search name, ID, or department')}
              aria-label={translate('搜索可预演员工', 'Search rehearsal employees')}
            />
          </label>
          <div className="admin-employee-access-list-actions">
            <button
              type="button"
              className="admin-employee-access-list-action"
                    onClick={() => setEmployeeAccessIds((current: string[]) => employeeAccessAllVisibleSelected
                      ? current.filter((employeeId: string) => !employeeAccessVisibleIds.includes(employeeId))
                : [...new Set([...current, ...employeeAccessVisibleIds])])}
              disabled={!employeeAccessVisibleIds.length}
            >
              {employeeAccessAllVisibleSelected
                ? translate('清空当前结果', 'Clear visible')
                : translate('全选当前结果', 'Select visible')}
            </button>
            <span>{translatedTemplate(
              translate,
              '{count} 名员工',
              '{count} employees',
              { count: employeeAccessOptions.length },
            )}</span>
            <button
              type="button"
              className="btn btn-primary admin-employee-access-save-scope"
              onClick={() => void saveEmployeeAccess()}
              disabled={employeeAccessSaving || !employeeAccessReady || employeeAccessMode !== 'allowlist' || employeeAccessIds.length === 0}
            >
              {employeeAccessSaving
                ? translate('保存中', 'Saving')
                : translate('保存员工范围', 'Save employee scope')}
            </button>
          </div>
          <div className="admin-employee-access-list" aria-label={translate('可预演员工', 'Rehearsal employees')}>
            {employeeCatalogLoading && <p>{translate('正在读取员工目录…', 'Loading employee directory…')}</p>}
            {!employeeCatalogLoading && !(employeeCatalogResult?.items || []).length && <p>{translate('暂无员工数据，请先导入员工目录。', 'No employee records yet. Import the directory first.')}</p>}
            {!employeeCatalogLoading && Boolean(employeeCatalogResult?.items?.length) && !employeeAccessOptions.length && <p>{translate('没有匹配的员工。', 'No matching employees.')}</p>}
                  {employeeAccessOptions.map((employee: any) => {
              const employeeId = String(employee.employee_id || '');
              if (!employeeId) return null;
              const checked = employeeAccessIds.includes(employeeId);
              return (
                <label key={employeeId} className="admin-employee-access-option">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => {
                      // A checkbox is only meaningful for an allowlist.
                      // Keep the scope mode synchronized even if an old
                      // cached dialog renders the picker during a mode
                      // transition, so selected IDs cannot be silently
                      // saved while the account remains in "all" mode.
                      setEmployeeAccessMode('allowlist');
                            setEmployeeAccessIds((current: string[]) => checked
                              ? current.filter((id: string) => id !== employeeId)
                        : [...current, employeeId]);
                    }}
                  />
                  <span><strong>{employee.name || employee.employee_alias || employeeId}</strong><small>{employeeId}{employee.department ? ` · ${employee.department}` : ''}</small></span>
                </label>
              );
            })}
          </div>
        </>
      )}
      {employeeAccessError && <div className="auth-error" role="alert">{employeeAccessError}</div>}
      </>)}
      <div className="dialog-actions">
        <button className="btn btn-secondary" type="button" onClick={() => setEmployeeAccessTarget(null)} disabled={employeeAccessSaving}>{translate('取消', 'Cancel')}</button>
        <button className="btn btn-primary" type="button" onClick={() => void saveEmployeeAccess()} disabled={employeeAccessSaving || !employeeAccessReady}>
          {employeeAccessSaving && <LoaderCircle className="admin-loading-icon" size={17} aria-hidden="true" />}
          {employeeAccessSaving ? translate('保存中', 'Saving') : translate('保存设置', 'Save settings')}
        </button>
      </div>
    </section>
  </div>
)}

{deleteTarget && (
  <div
    className="modal-backdrop"
    onMouseDown={(event) => {
      if (event.target === event.currentTarget && !busy) closeDeleteDialog();
    }}
  >
    <section
      ref={deleteDialogRef}
      className="admin-confirm-dialog"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="admin-delete-title"
      aria-describedby="admin-delete-description"
      tabIndex={-1}
    >
      <div className="admin-confirm-dialog-icon is-danger" aria-hidden="true">
        <AlertTriangle size={21} />
      </div>
      <div className="admin-confirm-dialog-copy">
        <h2 id="admin-delete-title">
          {translate('删除账号授权', 'Remove account authorization')}
        </h2>
        <p id="admin-delete-description">
          {translate(
            '删除后该账号将无法继续登录，历史沟通记录仍会保留。',
            'This account will no longer be able to sign in. Historical conversation records will be retained.',
          )}
        </p>
        <strong>{deleteTarget.display_name || String(deleteTarget.email || '').split('@')[0] || translate('未命名账号', 'Unnamed account')}</strong>
        <small>{deleteTarget.email}</small>
        {deleteDialogErrorMessage && (
          <div className="auth-error" role="alert">{deleteDialogErrorMessage}</div>
        )}
      </div>
      <div className="dialog-actions">
        <button
          ref={deleteCancelRef}
          className="btn btn-secondary"
          type="button"
          onClick={closeDeleteDialog}
          disabled={busy}
        >
          {translate('取消', 'Cancel')}
        </button>
        <button
          className="btn admin-danger-button"
          type="button"
          onClick={() => void deleteAccount(deleteTarget)}
          disabled={busy}
        >
          {activeAccountAction === `delete:${deleteTarget.email}`
            ? <LoaderCircle className="admin-loading-icon" size={17} aria-hidden="true" />
            : <Trash2 size={17} aria-hidden="true" />}
          {activeAccountAction === `delete:${deleteTarget.email}`
            ? translate('正在删除', 'Removing')
            : translate('删除授权', 'Remove authorization')}
        </button>
      </div>
    </section>
  </div>
)}    </>
  );
}
