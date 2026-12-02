import type { AdminAccount, AdminEmployeeAccess } from './types';

export type AdminAccountFilter = 'all' | 'registered' | 'enabled' | 'pending' | 'disabled';

export function normalizedAdminEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function currentAdminEmployeeAccess(
  email: string | undefined,
  result: AdminEmployeeAccess | undefined,
  isLoading: boolean,
  error: unknown,
): AdminEmployeeAccess | undefined {
  if (!email || !result || isLoading || error != null) return undefined;
  return normalizedAdminEmail(result.email) === normalizedAdminEmail(email)
    ? result
    : undefined;
}

export type AdminPasswordValidationError = 'password_requirements' | 'password_matches_email';

export function validateAdminPassword(
  password: string,
  email: string,
): AdminPasswordValidationError | null {
  if (normalizedAdminEmail(password) === normalizedAdminEmail(email) && email.trim()) {
    return 'password_matches_email';
  }
  const length = [...password].length;
  const minimum = /^\p{Nd}+$/u.test(password) ? 8 : 15;
  return length < minimum || length > 128 ? 'password_requirements' : null;
}

export function isInactiveRegisteredAccount(account: AdminAccount): boolean {
  return account.registered && !account.is_active;
}

export function isAdminAccessExpired(account: Pick<AdminAccount, 'expires_at'>, now = Date.now()): boolean {
  if (!account.expires_at) return false;
  const timestamp = Date.parse(account.expires_at);
  return Number.isFinite(timestamp) && timestamp <= now;
}

export function canAdminAccountLogin(account: AdminAccount): boolean {
  return account.registered
    && account.is_active
    && account.whitelist_enabled
    && !isAdminAccessExpired(account);
}

export function isDisabledAdminAccount(account: AdminAccount): boolean {
  return !account.whitelist_enabled || isInactiveRegisteredAccount(account) || isAdminAccessExpired(account);
}

export function adminAccountMatchesFilter(
  account: AdminAccount,
  filter: AdminAccountFilter,
): boolean {
  if (filter === 'registered') return account.registered;
  if (filter === 'enabled') return canAdminAccountLogin(account);
  if (filter === 'pending') return !account.registered;
  if (filter === 'disabled') return isDisabledAdminAccount(account);
  return true;
}

export function upsertAdminAccount(
  accounts: readonly AdminAccount[],
  updated: AdminAccount,
): AdminAccount[] {
  const updatedEmail = normalizedAdminEmail(updated.email);
  return [
    ...accounts.filter((account) => normalizedAdminEmail(account.email) !== updatedEmail),
    updated,
  ].sort((left, right) => normalizedAdminEmail(left.email).localeCompare(
    normalizedAdminEmail(right.email),
    'en',
  ));
}

export function removeAdminAccount(
  accounts: readonly AdminAccount[],
  email: string,
): AdminAccount[] {
  const removedEmail = normalizedAdminEmail(email);
  return accounts.filter(
    (account) => normalizedAdminEmail(account.email) !== removedEmail,
  );
}
