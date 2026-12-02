import { useAdminPageContext } from './AdminPageContext';

export default function AdminAccountsSection() {
  const { accountListHeadingRef, translate, translatedTemplate, filteredAccounts, accounts, MaterialFilledButton, provisionOpen, setProvisionOpen, Plus, submitProvision, mode, setMode, MaterialOutlinedTextField, email, setEmail, displayName, setDisplayName, password, setPassword, confirmPassword, setConfirmPassword, busy, loadingAccounts, activeAccountAction, MaterialFilterChip, accountFilter, setAccountFilter, registeredCount, enabledCount, pendingCount, disabledCount, accountSearch, setAccountSearch, Search, X, isInactiveRegisteredAccount, isAdminAccessExpired, canAdminAccountLogin, normalizedAdminEmail, Link, MaterialSwitch, toggleWhitelist, MaterialIconButton, openEmployeeAccessDialog, openPasswordDialog, setDeleteTarget, setDeleteDialogError, setError, setMessage, LoaderCircle, KeyRound, Trash2, accountQueryError, formatAccessExpiry } = useAdminPageContext();
  return (
          <section
            id="admin-panel-accounts"
            className="admin-account-workspace"
            role="tabpanel"
            aria-labelledby="admin-nav-accounts"
          >
            <section className="admin-account-panel">
              <header className="admin-list-head">
                <div>
                  <h2 ref={accountListHeadingRef} tabIndex={-1}>
                    {translate('授权账号', 'Authorized accounts')}
                  </h2>
                  <small>
                    {translatedTemplate(
                      translate,
                      '显示 {visible} / {total} 个账号',
                      'Showing {visible} of {total} accounts',
                      { visible: filteredAccounts.length, total: accounts.length },
                    )}
                  </small>
                </div>
                <MaterialFilledButton
                  className="btn btn-primary admin-add-account-trigger"
                  type="button"
                  aria-expanded={provisionOpen}
                  aria-controls="admin-provision-panel"
                  onClick={() => setProvisionOpen((current: boolean) => !current)}
                >
                  <Plus slot="icon" size={17} aria-hidden="true" />
                  {translate('添加账户', 'Add account')}
                </MaterialFilledButton>
              </header>
              {provisionOpen && (
              <form id="admin-provision-panel" className="admin-provision-panel" onSubmit={submitProvision}>
              <header className="admin-panel-heading">
                <h2>{translate('新增授权', 'Add authorization')}</h2>
              </header>
              <div
                className="segmented-control"
                aria-label={translate('授权方式', 'Authorization method')}
              >
                <button
                  type="button"
                  className={mode === 'whitelist' ? 'active' : ''}
                  aria-pressed={mode === 'whitelist'}
                  onClick={() => setMode('whitelist')}
                >
                  {translate('仅加入白名单', 'Allowlist only')}
                </button>
                <button
                  type="button"
                  className={mode === 'account' ? 'active' : ''}
                  aria-pressed={mode === 'account'}
                  onClick={() => setMode('account')}
                >
                  {translate('直接创建账号', 'Create account')}
                </button>
              </div>
              <MaterialOutlinedTextField
                className="admin-provision-field"
                label={translate('邮箱', 'Email')}
                type="email"
                value={email}
                placeholder="name@company.com"
                autoComplete="email"
                spellCheck={false}
                onValueChange={(value: string) => setEmail(value)}
                required
              />
              {mode === 'whitelist' && (
                <small>{translate(
                  '仅允许此邮箱，账号仍需管理员创建后才能登录。',
                  'Allowlisting the email does not create a sign-in account.',
                )}</small>
              )}
              {mode === 'account' && (
                <>
                  <MaterialOutlinedTextField
                    className="admin-provision-field"
                    label={translate('显示名称', 'Display name')}
                    value={displayName}
                    placeholder={translate('选填', 'Optional')}
                    onValueChange={(value: string) => setDisplayName(value)}
                  />
                  <MaterialOutlinedTextField
                    className="admin-provision-field"
                    label={translate('密码', 'Password')}
                    type="password"
                    value={password}
                    onValueChange={(value: string) => setPassword(value)}
                    autoComplete="new-password"
                    required
                  />
                  <MaterialOutlinedTextField
                    className="admin-provision-field"
                    label={translate('确认密码', 'Confirm password')}
                    type="password"
                    value={confirmPassword}
                    onValueChange={(value: string) => setConfirmPassword(value)}
                    autoComplete="new-password"
                    required
                  />
                  <small>{translate(
                    '至少 8 位数字，或至少 15 位字符',
                    'At least 8 digits or at least 15 characters',
                  )}</small>
                </>
              )}
              <MaterialFilledButton
                className="btn btn-primary admin-provision-submit"
                type="submit"
                disabled={busy || loadingAccounts}
              >
                {activeAccountAction === 'provision'
                  ? translate('处理中', 'Processing')
                  : mode === 'whitelist'
                    ? translate('加入白名单', 'Add to allowlist')
                    : translate('创建账号', 'Create account')}
              </MaterialFilledButton>
              </form>
              )}
              <div
                className="admin-account-filters"
                role="group"
                aria-label={translate('按账号状态筛选', 'Filter by account status')}
              >
                {([
                  ['all', translate('全部', 'All'), accounts.length],
                  ['registered', translate('已注册', 'Registered'), registeredCount],
                  ['enabled', translate('可登录', 'Login enabled'), enabledCount],
                  ['pending', translate('待管理员创建', 'Awaiting admin creation'), pendingCount],
                  ['disabled', translate('已停用', 'Disabled'), disabledCount],
                ] as const).map(([value, label, count]) => (
                  <MaterialFilterChip
                    key={value}
                    className={`admin-account-filter-chip${accountFilter === value ? ' is-active' : ''}`}
                    selected={accountFilter === value}
                    aria-pressed={accountFilter === value}
                    aria-label={`${label} (${count})`}
                    onClick={() => {
                      setAccountFilter(value);
                    }}
                  >
                    <span>{label}</span>
                    <small>{count}</small>
                  </MaterialFilterChip>
                ))}
              </div>
              <label className="admin-account-search">
                <Search size={16} aria-hidden="true" />
                <span className="sr-only">{translate('搜索账号', 'Search accounts')}</span>
                <input
                  type="search"
                  value={accountSearch}
                  onChange={(event) => setAccountSearch(event.target.value)}
                  placeholder={translate('搜索邮箱、姓名、部门或公司', 'Search email, name, department, or company')}
                  aria-label={translate('搜索授权账号', 'Search authorized accounts')}
                  autoComplete="off"
                />
                {accountSearch && (
                  <button
                    type="button"
                    className="admin-account-search-clear"
                    onClick={() => setAccountSearch('')}
                    aria-label={translate('清除账号搜索', 'Clear account search')}
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                )}
              </label>
              <div
                className="admin-table"
                role="table"
                aria-label={translate('授权账号列表', 'Authorized account list')}
                aria-busy={loadingAccounts}
              >
                <div className="admin-table-header" role="row">
                  <span role="columnheader">{translate('账号', 'Account')}</span>
                  <span role="columnheader">{translate('身份', 'Status')}</span>
                  <span role="columnheader">{translate('白名单与登录', 'Allowlist and login')}</span>
                  <span role="columnheader">{translate('操作', 'Actions')}</span>
                </div>
                {filteredAccounts.map((account: any) => {
                  const protectedAdmin = account.role === 'admin';
                  const inactiveRegistered = isInactiveRegisteredAccount(account);
                  const accessExpired = isAdminAccessExpired(account);
                  const loginEnabled = canAdminAccountLogin(account);
                  const accountStatus = protectedAdmin
                    ? 'admin'
                    : inactiveRegistered
                      ? 'inactive'
                    : account.registered && !inactiveRegistered
                      ? 'registered'
                      : 'pending';
                  const accessStatus = protectedAdmin
                    ? 'protected'
                    : loginEnabled || (!account.registered && account.whitelist_enabled)
                      ? 'enabled'
                      : 'disabled';
                  const toggleBusy = activeAccountAction === `toggle:${account.email}`;
                  const deleteBusy = activeAccountAction === `delete:${account.email}`;
                  const passwordBusy = activeAccountAction === `reset:${account.email}`
                    || activeAccountAction === `restore:${account.email}`;
                  return (
                    <div
                      className={`admin-table-row${toggleBusy || deleteBusy || passwordBusy ? ' is-busy' : ''}`}
                      role="row"
                      key={account.email}
                    >
                      <div className="admin-account-name" role="cell">
                        <strong>{account.display_name || String(account.email || '').split('@')[0] || translate('未命名账号', 'Unnamed account')}</strong>
                        <span>
                          <Link
                            to={`/admin?section=usage&user=${encodeURIComponent(normalizedAdminEmail(account.email))}`}
                            title={translatedTemplate(
                              translate,
                              '查看 {email} 的使用记录',
                              'View usage records for {email}',
                              { email: account.email },
                            )}
                            aria-label={translatedTemplate(
                              translate,
                              '查看 {email} 的使用记录',
                              'View usage records for {email}',
                              { email: account.email },
                            )}
                          >
                            {account.email}
                          </Link>
                        </span>
                      </div>
                      <span className={`account-role is-${accountStatus}`} role="cell">
                        {protectedAdmin
                          ? translate('管理员', 'Administrator')
                          : inactiveRegistered
                            ? translate('账号已停用', 'Account inactive')
                            : account.registered
                              ? translate('已注册', 'Registered')
                              : translate('待注册', 'Pending registration')}
                      </span>
                      <div className="admin-access-cell" role="cell">
                        <MaterialSwitch
                          className="admin-switch admin-material-switch"
                          role="switch"
                          aria-checked={account.whitelist_enabled}
                          aria-pressed={account.whitelist_enabled}
                          aria-label={translatedTemplate(
                            translate,
                            '{email} 的白名单授权',
                            'Allowlist access for {email}',
                            { email: account.email },
                          )}
                          disabled={protectedAdmin || inactiveRegistered || busy || loadingAccounts}
                          selected={account.whitelist_enabled}
                          onSelectedChange={() => void toggleWhitelist(account)}
                        />
                        <span className={`admin-access-state is-${toggleBusy ? 'updating' : accessStatus}`}>
                          {toggleBusy
                            ? translate('更新中', 'Updating')
                            : protectedAdmin
                              ? translate('受保护', 'Protected')
                              : inactiveRegistered
                                ? translate('账号已停用', 'Account inactive')
                                : accessExpired
                                  ? translate('使用权限已过期', 'Usage access expired')
                                : loginEnabled
                                  ? translate('可登录', 'Login enabled')
                                  : account.whitelist_enabled && !account.registered
                                    ? translate('待管理员创建', 'Awaiting admin creation')
                                    : translate('已停用', 'Disabled')}
                        </span>
                        {!protectedAdmin && (
                          <small className={`admin-access-expiry${accessExpired ? ' is-expired' : ''}`}>
                            {formatAccessExpiry(translate, account.expires_at)}
                          </small>
                        )}
                      </div>
                      <div className="admin-row-actions" role="cell">
                        <button
                          className="admin-account-scope-button"
                          type="button"
                          disabled={busy || loadingAccounts || !account.registered || protectedAdmin}
                          onClick={() => openEmployeeAccessDialog(account)}
                          aria-label={protectedAdmin
                            ? translate('管理员始终拥有完整权限', 'Administrators always retain full access')
                            : account.registered
                            ? translate('设置可预演员工和权限', 'Set rehearsal employees and permissions')
                              : translate('管理员创建账号后才可设置预演范围', 'Create the account as an administrator before setting rehearsal access')}
                        >
                          {translate('预演权限', 'Rehearsal access')}
                        </button>
                        {account.registered && (
                          <MaterialIconButton
                            className="admin-material-icon-button"
                            type="button"
                            disabled={busy || loadingAccounts}
                            onClick={() => openPasswordDialog(
                              account,
                              inactiveRegistered ? 'restore' : 'reset',
                            )}
                            aria-label={inactiveRegistered
                              ? translatedTemplate(
                                translate,
                                '恢复 {email} 并设置新密码',
                                'Restore {email} with a new password',
                                { email: account.email },
                              )
                              : translatedTemplate(
                                translate,
                                '重置 {email} 的密码',
                                'Reset the password for {email}',
                                { email: account.email },
                              )}
                          >{passwordBusy ? <LoaderCircle className="admin-loading-icon" size={17} aria-hidden="true" /> : <KeyRound size={17} aria-hidden="true" />}</MaterialIconButton>
                        )}
                        {!protectedAdmin && (
                          <MaterialIconButton
                            className="admin-material-icon-button danger"
                            type="button"
                            disabled={busy || loadingAccounts}
                            onClick={() => {
                              setDeleteTarget(account);
                              setDeleteDialogError(null);
                              setError(null);
                              setMessage(null);
                            }}
                            aria-label={translatedTemplate(
                              translate,
                              '删除 {email} 的授权',
                              'Remove authorization for {email}',
                              { email: account.email },
                            )}
                          >{deleteBusy ? <LoaderCircle className="admin-loading-icon" size={17} aria-hidden="true" /> : <Trash2 size={17} aria-hidden="true" />}</MaterialIconButton>
                        )}
                      </div>
                    </div>
                  );
                })}
                {loadingAccounts && !accounts.length && (
                  <div
                    className="admin-table-skeleton"
                    aria-label={translate('正在读取账号', 'Loading accounts')}
                  >
                    {[0, 1, 2].map((item) => <span key={item} aria-hidden="true" />)}
                  </div>
                )}
                {!loadingAccounts
                  && !accountQueryError
                  && !filteredAccounts.length && (
                  <div className="admin-empty">
                    {accountFilter !== 'all'
                      ? translate('没有匹配的账号。', 'No accounts match these filters.')
                      : translate('暂无授权账号。', 'No authorized accounts yet.')}
                  </div>
                )}
              </div>
            </section>
          </section>
  );
}
