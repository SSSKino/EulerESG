import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { currentAdminEmployeeAccess, validateAdminPassword } from '../src/features/admin/accountRules.ts';
import type { AdminEmployeeAccess } from '../src/features/admin/types.ts';

const readSource = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('admin account management exposes employee scope and unified permission controls', () => {
  const api = readSource('../src/features/admin/api.ts');
  const page = [
    readSource('../src/features/admin/components/AdminPage.tsx'),
    readSource('../src/features/admin/components/AdminAccountDialogs.tsx'),
  ].join('\n');
  const types = readSource('../src/features/admin/types.ts');

  assert.match(api, /getAdminEmployeeAccess: build\.query/u);
  assert.match(api, /updateAdminEmployeeAccess: build\.mutation/u);
  assert.match(api, /\/auth\/admin\/accounts\/\$\{encodeURIComponent\(email\)\}\/employee-access/u);
  assert.match(api, /getAdminPermissionCatalog: build\.query/u);
  assert.match(page, /账号使用权限与预演范围/u);
  assert.match(page, /employeeAccessMode/u);
  assert.match(page, /employeeAccessPermissions/u);
  assert.match(page, /useSearchEmployeesQuery\('', \{ skip: !shouldLoadEmployees \}\)/u);
  assert.match(types, /employee_scope_mode/u);
  assert.match(types, /AdminEmployeeAccess/u);
});

test('never uses a mismatched, stale while fetching, or failed employee-access read', () => {
  const access: AdminEmployeeAccess = {
    email: 'first@example.com',
    scope_mode: 'allowlist',
    employee_ids: ['employee-1'],
    permissions: ['rehearsal.start'],
    expires_at: '2027-01-01T00:00:00Z',
  };
  assert.equal(currentAdminEmployeeAccess(' FIRST@example.com ', access, false, undefined), access);
  assert.equal(currentAdminEmployeeAccess('second@example.com', access, false, undefined), undefined);
  assert.equal(currentAdminEmployeeAccess('first@example.com', undefined, false, undefined), undefined);
  assert.equal(currentAdminEmployeeAccess('first@example.com', access, true, undefined), undefined);
  assert.equal(currentAdminEmployeeAccess('first@example.com', access, false, { status: 503 }), undefined);
  assert.equal(currentAdminEmployeeAccess(undefined, access, false, undefined), undefined);
});

test('blocks saving when the current account query has not initialized the permission draft', () => {
  const page = readSource('../src/features/admin/components/AdminPage.tsx');
  const dialogs = readSource('../src/features/admin/components/AdminAccountDialogs.tsx');
  assert.match(page, /currentData: employeeAccessResult/u);
  assert.match(page, /employeeAccessDraftSource === verifiedEmployeeAccess/u);
  assert.match(page, /if \(!employeeAccessTarget \|\| !employeeAccessReady \|\| employeeAccessSaving\) return;/u);
  assert.match(dialogs, /employeeAccessLoadError \? \([\s\S]*?role="alert"[\s\S]*?refetchEmployeeAccess\(\)/u);
  assert.match(dialogs, /disabled=\{employeeAccessSaving \|\| !employeeAccessReady\}/u);
});

test('account provisioning rejects the email as password and enforces the full length policy', () => {
  const email = 'manager@example.com';
  assert.equal(validateAdminPassword(' Manager@EXAMPLE.com ', email), 'password_matches_email');
  assert.equal(validateAdminPassword('1234567', email), 'password_requirements');
  assert.equal(validateAdminPassword('12345678', email), null);
  assert.equal(validateAdminPassword('a'.repeat(128), email), null);
  assert.equal(validateAdminPassword('a'.repeat(129), email), 'password_requirements');
});
