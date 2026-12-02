import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const readSource = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('routes administrator account commands through the admin feature API', () => {
  const adminApi = readSource('../src/features/admin/api.ts');
  const adminPage = readSource('../src/features/admin/components/AdminPage.tsx');
  const knowledgePanel = readSource('../src/features/admin/components/AdminKnowledgeBasePanel.tsx');

  for (const endpoint of [
    'updateAdminAccountAttributes',
    'createAdminAccount',
    'restoreAdminAccount',
    'deleteAdminAccount',
    'resetAdminAccountPassword',
    'updateAdminWhitelist',
  ]) {
    assert.match(adminApi, new RegExp(`${endpoint}: build\\.mutation`, 'u'));
    assert.match(adminApi, new RegExp(`use${endpoint.charAt(0).toUpperCase()}${endpoint.slice(1)}Mutation`, 'u'));
  }

  assert.match(adminPage, /useCreateAdminAccountMutation/u);
  assert.match(adminPage, /createAdminAccount\([\s\S]*?\.unwrap\(\)/u);
  assert.match(adminApi, /restoreAdminAccount: build\.mutation[\s\S]*?encodeURIComponent\(email\)\}\/restore[\s\S]*?method: 'POST'[\s\S]*?body: \{ password \}/u);
  const provision = adminPage.split('const submitProvision', 2)[1].split('const openPasswordDialog', 1)[0];
  assert.match(provision, /existingAccount\?\.registered[\s\S]*?account_requires_restore/u);
  assert.doesNotMatch(provision, /restoreAdminAccount\(|setMessage\('account_restored'\)/u);
  const passwords = adminPage.split('const submitAccountPassword', 2)[1].split('const deleteAccount', 1)[0];
  assert.match(passwords, /if \(dialogMode === 'restore'\) \{\s*await restoreAdminAccount\([\s\S]*?\.unwrap\(\)/u);
  assert.doesNotMatch(passwords, /createAdminAccount\(/u);
  assert.match(adminPage, /deleteAdminAccountMutation\(account\.email\)\.unwrap\(\)/u);
  assert.match(adminPage, /resetAdminAccountPassword\([\s\S]*?\.unwrap\(\)/u);
  assert.match(adminPage, /updateAdminWhitelist\([\s\S]*?\.unwrap\(\)/u);
  assert.doesNotMatch(adminPage, /authApi\.(createAccount|deleteAccount|resetPassword|updateWhitelist)\(/u);
  assert.match(knowledgePanel, /useUpdateAdminAccountAttributesMutation/u);
  assert.match(knowledgePanel, /updateAdminAccountAttributes\([\s\S]*?\.unwrap\(\)/u);
  assert.doesNotMatch(knowledgePanel, /authApi\.updateAccountAttributes\(/u);
});

test('uses RTK Query for both account and employee catalogs while keeping table drafts local', () => {
  const adminPage = readSource('../src/features/admin/components/AdminPage.tsx');

  assert.match(adminPage, /useGetAdminAccountsQuery\(undefined, \{\s*skip: user\?\.role !== 'admin' \|\| activeSection !== 'accounts',\s*\}\)/u);
  assert.match(adminPage, /const accountQueryErrorMessage = accountQueryError == null\s*\?/u);
  assert.match(adminPage, /const accounts = accountsResult\?\.items \|\| \[\]/u);
  assert.doesNotMatch(adminPage, /const \[accounts, setAccounts\]/u);
  assert.doesNotMatch(adminPage, /accountQueryRef|accountRequestRef|loadAccounts/u);
  assert.match(adminPage, /useSearchEmployeesQuery\('', \{ skip: !shouldLoadEmployees \}\)/u);
  assert.match(adminPage, /refetch: refetchEmployees/u);
  assert.match(adminPage, /employeeDraftDirtyRef/u);
  assert.doesNotMatch(adminPage, /useLazySearchEmployeesQuery|employeeQueryRef|employeeRequestRef|mountedRef/u);
});
