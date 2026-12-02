import usageStyles from './AdminUsageSession.module.css';
import exportStyles from './AdminExportPanel.module.css';
import accountStyles from './AdminAccountPanel.module.css';
import employeeStyles from './AdminEmployeePanel.module.css';
import styles from './AdminPage.module.css';
import materialStyles from './MaterialWeb.module.css';
import {
  AlertTriangle,
  EyeOff,
  KeyRound,
  LoaderCircle,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  type ClipboardEvent as ReactClipboardEvent,
  type FormEvent,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  type EmployeeImportResponse,
  type EmployeeUpsertRequest,
  useImportEmployeesMutation,
  useUpsertEmployeesMutation,
} from '../../employees';
import {
  useCreateAdminAccountMutation,
  useDeleteAdminAccountMutation,
  useGetAdminEmployeeAccessQuery,
  useGetAdminAccountsQuery,
  useResetAdminAccountPasswordMutation,
  useRestoreAdminAccountMutation,
  useUpdateAdminWhitelistMutation,
  useUpdateAdminEmployeeAccessMutation,
} from '../api';
import {
  MaterialFilledButton,
  MaterialFilterChip,
  MaterialIconButton,
  MaterialOutlinedTextField,
  MaterialSwitch,
} from './MaterialWeb';
import { RouteRedirect } from '../../../routes/RouteLoading';
import { useSearchEmployeesQuery } from '../../employees';
import { useDialogFocus } from '../../../hooks/useDialogFocus';
import { useLanguage } from '../../../i18n/LanguageContext';
import { useAuthState } from '../../auth/runtime';
import type { AdminAccount, AdminEmployeeAccess } from '../types';
import {
  adminAccountMatchesFilter,
  canAdminAccountLogin,
  currentAdminEmployeeAccess,
  isDisabledAdminAccount,
  isAdminAccessExpired,
  isInactiveRegisteredAccount,
  normalizedAdminEmail,
  validateAdminPassword,
  type AdminAccountFilter,
  type AdminPasswordValidationError,
} from '../accountRules';
import {
  ADMIN_EMPLOYEE_ACTIVE_VIEW_SESSION_KEY,
  ADMIN_EMPLOYEE_COLUMN_STORAGE_KEY,
  ADMIN_EMPLOYEE_SAVED_VIEWS_SESSION_KEY,
  clearLegacyAdminEmployeeViewPreferences,
} from '../employeeViewPreferences';
import { AdminHeader } from './AdminHeader';
import { userFacingErrorMessage } from '../../../utils/displayText';
import { AdminPageContext } from './AdminPageContext';

const AdminOverviewPanel = lazy(() => import('./AdminOverviewPanel').then(({ default: panel }) => ({ default: panel })));
const AdminKnowledgeBasePanel = lazy(() => import('./AdminKnowledgeBasePanel').then(({ AdminKnowledgeBasePanel: panel }) => ({ default: panel })));
const AdminExportPanel = lazy(() => import('./AdminExportPanel').then(({ AdminExportPanel: panel }) => ({ default: panel })));
const AdminAccountsSection = lazy(() => import('./AdminAccountsSection'));
const AdminEmployeesSection = lazy(() => import('./AdminEmployeesSection'));
const AdminAccountDialogs = lazy(() => import('./AdminAccountDialogs'));

function AdminSectionFallback({ label }: { label: string }) {
  return (
    <div className="admin-section-loading" role="status" aria-live="polite" aria-label={label}>
      <div className="admin-table-skeleton" aria-hidden="true">
        {Array.from({ length: 4 }, (_, index) => <span key={index} />)}
      </div>
      <span className="sr-only">{label}</span>
    </div>
  );
}

type ProvisionMode = 'whitelist' | 'account';
type AdminSection = 'accounts' | 'employees' | 'knowledge' | 'exports';
type AdminPageSection = AdminSection | 'overview';
type AccountCatalogStatus = 'idle' | 'loading' | 'ready' | 'error';
type PasswordDialogMode = 'reset' | 'restore';
type Translate = (source: string, english?: string) => string;

type AdminValidationErrorCode =
  | AdminPasswordValidationError
  | 'password_mismatch'
  | 'account_exists'
  | 'account_requires_restore';
type AdminRequestErrorCode =
  | 'account_operation'
  | 'account_restore'
  | 'password_reset'
  | 'account_delete'
  | 'allowlist_update';
type AdminFeedbackError =
  | { kind: 'validation'; code: AdminValidationErrorCode }
  | { kind: 'request'; cause: unknown; fallbackCode: AdminRequestErrorCode };
type AdminFeedbackMessageCode =
  | 'allowlist_restored_account_inactive'
  | 'allowlist_added'
  | 'account_restored'
  | 'account_created'
  | 'password_reset'
  | 'account_deleted';

/** Convert the API's UTC instant to the browser-local value expected by datetime-local. */
function toLocalDateTimeInput(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Convert a datetime-local value back to the UTC ISO contract, or null for permanent access. */
function toUtcExpiry(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const timestamp = new Date(trimmed);
  return Number.isFinite(timestamp.getTime()) ? timestamp.toISOString() : null;
}

function formatAccessExpiry(translate: Translate, value: string | null | undefined): string {
  if (!value) return translate('永久有效', 'No expiry');
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return translate('期限无效', 'Invalid expiry');
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/**
 * Keep account-catalog failures actionable.  The generic request copy hides
 * the important distinction between an expired admin session, a permissions
 * problem, and an unavailable API/database.  API validation details (for
 * example an invalid email domain) still flow through userFacingErrorMessage.
 */
function adminAccountQueryErrorMessage(translate: Translate, error: unknown): string {
  if (!error || typeof error !== 'object' || Array.isArray(error)) {
    return userFacingErrorMessage(
      error,
      undefined,
      translate('无法读取白名单账号，请检查网络连接后重试。', 'Unable to load allowlisted accounts. Check your connection and try again.'),
    );
  }
  const payload = error as Record<string, unknown>;
  const rawStatus = payload.status;
  const status = rawStatus === 'PARSING_ERROR' && typeof payload.originalStatus === 'number'
    ? payload.originalStatus
    : rawStatus;
  if (status === 401) {
    return translate('登录状态已失效，请重新登录。', 'Your sign-in session has expired. Please sign in again.');
  }
  if (status === 403) {
    return translate('当前账号没有读取白名单账号的权限。', 'This account does not have permission to read allowlisted accounts.');
  }
  if (typeof status === 'number' && status >= 500) {
    return translate('账号服务暂时不可用，请稍后重试。', 'The account service is temporarily unavailable. Please try again later.');
  }
  if (status === 'FETCH_ERROR' || status === 'TIMEOUT_ERROR') {
    return translate('无法连接账号服务，请检查网络连接后重试。', 'Unable to reach the account service. Check your connection and try again.');
  }
  return userFacingErrorMessage(
    error,
    undefined,
    translate('无法读取白名单账号，请稍后重试。', 'Unable to load allowlisted accounts. Please try again later.'),
  );
}

interface PasswordDialogState {
  mode: PasswordDialogMode;
  account: AdminAccount;
}

interface EmployeeImportIssue {
  row: number | string;
  error: string;
}

type EmployeeSheetProfile = Record<string, string>;

interface EmployeeSheetRow {
  rowId: string;
  employee_id: string;
  employee_alias: string;
  name: string;
  department: string;
  role: string;
  manager: string;
  profile_text: string;
  profile: EmployeeSheetProfile;
}

interface EmployeeSheetColumn {
  key: string;
  label: string;
  english: string;
  multiline?: boolean;
}

const EMPLOYEE_SHEET_COLUMNS: EmployeeSheetColumn[] = [
  { key: 'employee_id', label: '员工 ID', english: 'Employee ID' },
  { key: 'name', label: '姓名', english: 'Name' },
  { key: 'employee_alias', label: '员工代称', english: 'Employee alias' },
  { key: 'department', label: '部门', english: 'Department' },
  { key: 'role', label: '岗位', english: 'Role' },
  { key: 'manager', label: '直属经理', english: 'Manager' },
  { key: 'profile.level', label: '职级', english: 'Level' },
  { key: 'profile.reporting_line', label: '汇报线', english: 'Reporting line' },
  { key: 'profile.performance_rating', label: '绩效评级', english: 'Performance rating' },
  { key: 'profile.tcl', label: 'TCL', english: 'TCL' },
  { key: 'profile.review_cycle', label: '绩效周期', english: 'Review cycle' },
  { key: 'profile.conversation_topic', label: '沟通主题', english: 'Conversation topic' },
  { key: 'profile.key_goals', label: '关键目标', english: 'Key goals', multiline: true },
  { key: 'profile.facts', label: '绩效事实', english: 'Performance facts', multiline: true },
  { key: 'profile.past_ratings', label: '历史评级', english: 'Past ratings', multiline: true },
  { key: 'profile.historical_feedback', label: '历史反馈', english: 'Historical feedback', multiline: true },
  { key: 'profile.previous_improvement_discussion', label: '既往改进沟通', english: 'Previous improvement discussion' },
  { key: 'profile.management_actions', label: '管理动作', english: 'Management actions', multiline: true },
  { key: 'profile.has_pip', label: '是否有 PIP', english: 'Has PIP' },
  { key: 'profile.involves_promotion_salary_transfer', label: '晋升/薪资/转岗事项', english: 'Promotion / salary / transfer' },
  { key: 'profile.employee_status_summary', label: '员工状态摘要', english: 'Employee status summary', multiline: true },
  { key: 'profile.current_career_elements', label: '当前职业要素', english: 'Current career elements', multiline: true },
];

const EMPLOYEE_DEFAULT_COLUMN_KEYS = [
  'employee_id',
  'name',
  'department',
  'role',
  'manager',
  'profile.level',
  'profile.performance_rating',
  'profile.has_pip',
  'profile.conversation_topic',
];

type EmployeeSavedViewDefinition = {
  key: string;
  label: string;
  english: string;
  columnKeys: string[];
  filters?: EmployeeFilter[];
};

type EmployeeFilterKey = (typeof EMPLOYEE_SHEET_COLUMNS)[number]['key'];
type EmployeeFilterOperator = 'equals' | 'contains' | 'lte' | 'gte';

interface EmployeeFilter {
  key: EmployeeFilterKey;
  operator: EmployeeFilterOperator;
  value: string;
}

const EMPLOYEE_SAVED_VIEW_DEFINITIONS: EmployeeSavedViewDefinition[] = [
  {
    key: 'all',
    label: '全部员工',
    english: 'All employees',
    columnKeys: EMPLOYEE_DEFAULT_COLUMN_KEYS,
  },
  {
    key: 'attention',
    label: '需要关注',
    english: 'Needs attention',
    columnKeys: ['employee_id', 'name', 'department', 'role', 'manager', 'profile.performance_rating', 'profile.has_pip', 'profile.employee_status_summary'],
  },
  {
    key: 'missing',
    label: '缺少资料',
    english: 'Missing data',
    columnKeys: ['employee_id', 'name', 'department', 'role', 'manager', 'profile.level', 'profile.performance_rating'],
  },
  {
    key: 'performance',
    label: '绩效',
    english: 'Performance',
    columnKeys: ['employee_id', 'name', 'department', 'profile.performance_rating', 'profile.past_ratings', 'profile.key_goals', 'profile.facts'],
  },
  {
    key: 'career',
    label: '职业发展',
    english: 'Career',
    columnKeys: ['employee_id', 'name', 'department', 'profile.level', 'profile.tcl', 'profile.current_career_elements', 'profile.involves_promotion_salary_transfer'],
  },
  {
    key: 'management',
    label: '管理沟通',
    english: 'Management',
    columnKeys: ['employee_id', 'name', 'department', 'manager', 'profile.employee_status_summary', 'profile.conversation_topic', 'profile.management_actions'],
  },
  {
    key: 'data-quality',
    label: '数据质量',
    english: 'Data quality',
    columnKeys: ['employee_id', 'name', 'department', 'role', 'manager', 'profile.level', 'profile.performance_rating'],
  },
];

const EMPLOYEE_FILTER_FIELDS: Array<{ key: EmployeeFilterKey; label: string; english: string }> = EMPLOYEE_SHEET_COLUMNS.map((column) => ({
  key: column.key,
  label: column.label,
  english: column.english,
}));

const EMPLOYEE_DETAIL_GROUPS = [
  {
    key: 'identity',
    label: '基本信息',
    english: 'Identity',
    fields: ['employee_id', 'name', 'employee_alias', 'department', 'role', 'manager', 'profile.reporting_line', 'profile.level'],
  },
  {
    key: 'performance',
    label: '绩效资料',
    english: 'Performance',
    fields: ['profile.performance_rating', 'profile.tcl', 'profile.review_cycle', 'profile.key_goals', 'profile.facts', 'profile.past_ratings', 'profile.historical_feedback', 'profile.employee_status_summary'],
  },
  {
    key: 'conversation',
    label: '沟通与管理动作',
    english: 'Conversation & actions',
    fields: ['profile.conversation_topic', 'profile.previous_improvement_discussion', 'profile.management_actions', 'profile.has_pip', 'profile.involves_promotion_salary_transfer'],
  },
  {
    key: 'career',
    label: '职业与补充信息',
    english: 'Career & context',
    fields: ['profile.current_career_elements', 'profile_text'],
  },
] as const;

const PROFILE_LIST_KEYS = new Set([
  'key_goals',
  'past_ratings',
  'historical_feedback',
  'management_actions',
  'current_career_elements',
]);

const PROFILE_JSON_KEYS = new Set(['sensitive_constraints']);

function createEmployeeSheetRow(seed: Partial<EmployeeSheetRow> = {}): EmployeeSheetRow {
  return {
    rowId: seed.rowId || `employee-row-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    employee_id: seed.employee_id || '',
    employee_alias: seed.employee_alias || '',
    name: seed.name || '',
    department: seed.department || '',
    role: seed.role || '',
    manager: seed.manager || '',
    profile_text: seed.profile_text || '',
    profile: { ...(seed.profile || {}) },
  };
}

function employeeSheetValue(value: unknown, key?: string): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map((item) => {
      if (typeof item === 'string') return item;
      if (key === 'facts' && item && typeof item === 'object') return JSON.stringify(item);
      if (item && typeof item === 'object' && 'description' in item) {
        return String((item as { description?: unknown }).description || '');
      }
      return JSON.stringify(item);
    }).filter(Boolean).join('\n');
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function employeeRecordToSheetRow(record: {
  employee_id?: string | null;
  employee_alias?: string | null;
  name?: string | null;
  department?: string | null;
  role?: string | null;
  manager?: string | null;
  profile_text?: string | null;
  profile?: Record<string, unknown> | null;
}): EmployeeSheetRow {
  const profile = Object.fromEntries(
    Object.entries(record.profile || {}).map(([key, value]) => [key, employeeSheetValue(value, key)]),
  );
  return createEmployeeSheetRow({
    employee_id: record.employee_id || '',
    employee_alias: record.employee_alias || '',
    name: record.name || '',
    department: record.department || '',
    role: record.role || '',
    manager: record.manager || '',
    profile_text: record.profile_text || '',
    profile,
  });
}

function employeeSheetCell(row: EmployeeSheetRow, key: string): string {
  if (key.startsWith('profile.')) return row.profile[key.slice('profile.'.length)] || '';
  return row[key as keyof Omit<EmployeeSheetRow, 'rowId' | 'profile'>] || '';
}

function employeeSheetSummary(value: string, maxLength = 72): string {
  const parts = value.split(/\r?\n|;|；/u).map((item) => item.trim()).filter(Boolean);
  if (!parts.length) return '';
  const first = parts[0];
  const suffix = parts.length > 1 ? ` +${parts.length - 1}` : '';
  const available = Math.max(12, maxLength - suffix.length);
  const clipped = first.length > available ? `${first.slice(0, available - 1)}…` : first;
  return `${clipped}${suffix}`;
}

function employeeSheetColumnClass(key: string): string {
  return `admin-employee-sheet-column-${key.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '')}`;
}

function employeeRowMissingRequiredData(row: EmployeeSheetRow): boolean {
  return ['employee_id', 'name', 'department', 'role', 'manager', 'profile.level', 'profile.performance_rating']
    .some((key) => !employeeSheetCell(row, key).trim());
}

function employeeRowNeedsAttention(row: EmployeeSheetRow): boolean {
  const rating = Number(employeeSheetCell(row, 'profile.performance_rating').trim());
  const pip = employeeSheetCell(row, 'profile.has_pip').trim().toLowerCase();
  const hasPip = ['1', 'true', 'yes', 'y', '是', '有'].includes(pip);
  const transfer = employeeSheetCell(row, 'profile.involves_promotion_salary_transfer').trim().toLowerCase();
  const hasTransfer = ['1', 'true', 'yes', 'y', '是', '有'].includes(transfer);
  return (Number.isFinite(rating) && rating <= 2)
    || hasPip
    || Boolean(employeeSheetCell(row, 'profile.management_actions').trim())
    || hasTransfer;
}

function employeeRowMatchesSavedView(row: EmployeeSheetRow, viewKey: string): boolean {
  if (viewKey === 'missing' || viewKey === 'data-quality') {
    return employeeSheetRowHasData(row) && employeeRowMissingRequiredData(row);
  }
  if (viewKey === 'attention') return employeeRowNeedsAttention(row);
  return true;
}

function readEmployeeColumnKeys(): string[] {
  if (typeof window === 'undefined') return EMPLOYEE_DEFAULT_COLUMN_KEYS;
  try {
    const stored = JSON.parse(window.localStorage.getItem(ADMIN_EMPLOYEE_COLUMN_STORAGE_KEY) || 'null');
    if (!Array.isArray(stored)) return EMPLOYEE_DEFAULT_COLUMN_KEYS;
    const known = new Set(EMPLOYEE_SHEET_COLUMNS.map((column) => column.key));
    const keys = stored.filter((key): key is string => typeof key === 'string' && known.has(key));
    const required = ['employee_id', 'name'];
    return [...required, ...keys.filter((key) => !required.includes(key))];
  } catch {
    return EMPLOYEE_DEFAULT_COLUMN_KEYS;
  }
}

function readEmployeeSavedViewKey(): string {
  if (typeof window === 'undefined') return 'all';
  try {
    const value = window.sessionStorage.getItem(ADMIN_EMPLOYEE_ACTIVE_VIEW_SESSION_KEY);
    return value || 'all';
  } catch {
    return 'all';
  }
}

function readEmployeeSavedViews(): EmployeeSavedViewDefinition[] {
  if (typeof window === 'undefined') return [];
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(ADMIN_EMPLOYEE_SAVED_VIEWS_SESSION_KEY) || '[]');
    if (!Array.isArray(stored)) return [];
    const known = new Set(EMPLOYEE_SHEET_COLUMNS.map((column) => column.key));
    return stored.filter((view): view is EmployeeSavedViewDefinition => (
      view
      && typeof view === 'object'
      && typeof view.key === 'string'
      && view.key.startsWith('custom-')
      && typeof view.label === 'string'
      && typeof view.english === 'string'
      && Array.isArray(view.columnKeys)
    )).map((view) => ({
      ...view,
      columnKeys: view.columnKeys.filter((key) => known.has(key)),
      filters: Array.isArray(view.filters) ? view.filters.filter((filter): filter is EmployeeFilter => (
        filter
        && typeof filter === 'object'
        && known.has(filter.key)
        && ['equals', 'contains', 'lte', 'gte'].includes(filter.operator)
        && typeof filter.value === 'string'
      )) : [],
    })).filter((view) => view.columnKeys.length > 0);
  } catch {
    return [];
  }
}

function parseEmployeeProfileCell(key: string, value: string): unknown {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (PROFILE_JSON_KEYS.has(key)) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return { status: trimmed };
    }
  }
  if (key === 'facts') {
    return trimmed.split(/\r?\n|;|；/u).map((item) => {
      try {
        const parsed = JSON.parse(item.trim());
        if (parsed && typeof parsed === 'object' && typeof parsed.description === 'string') return parsed;
      } catch {
        // Keep a plain-text fact as a description below.
      }
      return { description: item.trim() };
    }).filter((item) => item.description);
  }
  if (PROFILE_LIST_KEYS.has(key)) {
    return trimmed.split(/\r?\n|;|；/u).map((item) => item.trim()).filter(Boolean);
  }
  return value;
}

function employeeSheetRowToPayload(row: EmployeeSheetRow): EmployeeUpsertRequest {
  const profile: Record<string, unknown> = {};
  Object.entries(row.profile).forEach(([key, value]) => {
    const parsed = parseEmployeeProfileCell(key, value);
    if (parsed !== undefined) profile[key] = parsed;
  });
  return {
    employee_id: row.employee_id.trim(),
    ...(row.employee_alias.trim() ? { employee_alias: row.employee_alias.trim() } : {}),
    ...(row.name.trim() ? { name: row.name.trim() } : {}),
    ...(row.department.trim() ? { department: row.department.trim() } : {}),
    ...(row.role.trim() ? { role: row.role.trim() } : {}),
    ...(row.manager.trim() ? { manager: row.manager.trim() } : {}),
    ...(row.profile_text.trim() ? { profile_text: row.profile_text.trim() } : {}),
    ...(Object.keys(profile).length ? { profile } : {}),
  };
}

function employeeSheetRowHasData(row: EmployeeSheetRow): boolean {
  return Boolean(
    row.employee_id.trim()
    || row.employee_alias.trim()
    || row.name.trim()
    || row.department.trim()
    || row.role.trim()
    || row.manager.trim()
    || row.profile_text.trim()
    || Object.values(row.profile).some((value) => value.trim()),
  );
}

function extractEmployeeImportIssues(value: unknown): EmployeeImportIssue[] {
  if (!value || typeof value !== 'object') return [];
  const errorValue = value as { payload?: unknown; data?: unknown };
  const payload = errorValue.payload ?? errorValue.data;
  if (!payload || typeof payload !== 'object') return [];
  const detail = (payload as { detail?: unknown }).detail ?? payload;
  if (!detail || typeof detail !== 'object') return [];
  const issues = (detail as { errors?: unknown }).errors;
  if (!Array.isArray(issues)) return [];
  return issues.flatMap((issue) => {
    if (!issue || typeof issue !== 'object') return [];
    const row = (issue as { row?: unknown }).row;
    const error = (issue as { error?: unknown }).error;
    if ((typeof row !== 'string' && typeof row !== 'number') || typeof error !== 'string') {
      return [];
    }
    return [{ row, error }];
  });
}

function translatedTemplate(
  translate: Translate,
  source: string,
  english: string,
  values: Readonly<Record<string, string | number>>,
): string {
  return translate(source, english).replace(/\{([a-z_]+)\}/giu, (placeholder, key: string) => (
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : placeholder
  ));
}

/**
 * Search employee/account records the way an administrator expects: ignore
 * casing and common separators, match partial values, and allow a short
 * query to span the searchable record instead of requiring an exact phrase.
 * This keeps the same behavior in the employee table, access picker, and
 * account list without adding another request for every keystroke.
 */
function adminSearchValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

function normalizeAdminSearchText(value: unknown): string {
  return adminSearchValue(value)
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[\s\-_./\\()[\]{}:;,|]+/g, '');
}

function isOrderedAdminSearchMatch(query: string, value: string): boolean {
  if (query.length < 2 || value.length < query.length) return false;
  let queryIndex = 0;
  for (const character of value) {
    if (character === query[queryIndex]) queryIndex += 1;
    if (queryIndex === query.length) return true;
  }
  return false;
}

function adminFuzzySearchMatches(query: string, values: unknown[]): boolean {
  const rawQuery = query.trim();
  if (!rawQuery) return true;
  const normalizedQuery = normalizeAdminSearchText(rawQuery);
  if (!normalizedQuery) return true;
  const searchable = values.map(normalizeAdminSearchText).filter(Boolean).join('');
  if (!searchable) return false;
  if (searchable.includes(normalizedQuery)) return true;

  // A multi-part query should still work when the words are separated by
  // punctuation or represented by different fields (for example “Chen Jie”).
  const queryParts = rawQuery
    .split(/\s+/)
    .map(normalizeAdminSearchText)
    .filter(Boolean);
  if (queryParts.length > 1 && queryParts.every((part) => searchable.includes(part))) return true;

  // Finally support a light subsequence match for short partial input, while
  // avoiding a very broad one-character match.
  return isOrderedAdminSearchMatch(normalizedQuery, searchable);
}

function adminValidationErrorMessage(
  translate: Translate,
  code: AdminValidationErrorCode,
): string {
  if (code === 'password_requirements') {
    return translate(
      '密码最多 128 个字符，需为至少 8 位数字或至少 15 个字符。',
      'Use at least 8 digits or at least 15 characters, with a maximum of 128 characters.',
    );
  }
  if (code === 'password_matches_email') {
    return translate('密码不能与账号邮箱相同。', 'The password cannot match the account email.');
  }
  if (code === 'account_exists') {
    return translate('该账号已存在。如需更换密码，请使用该账号的“重置密码”。', 'This account already exists. Use Reset password for the existing account.');
  }
  if (code === 'account_requires_restore') {
    return translate('该账号已停用，请在账号列表中使用“恢复账号”。', 'This account is inactive. Use Restore account from the account list.');
  }
  return translate('两次输入的密码不一致。', 'The passwords do not match.');
}

function adminRequestErrorFallback(
  translate: Translate,
  code: AdminRequestErrorCode,
): string {
  switch (code) {
    case 'account_restore':
      return translate('账号恢复失败。', 'The account could not be restored.');
    case 'password_reset':
      return translate('密码重置失败。', 'The password reset failed.');
    case 'account_delete':
      return translate('账号删除失败。', 'The account could not be deleted.');
    case 'allowlist_update':
      return translate('白名单更新失败。', 'The allowlist could not be updated.');
    default:
      return translate('账号处理失败。', 'The account operation failed.');
  }
}

function adminFeedbackErrorMessage(
  translate: Translate,
  feedback: AdminFeedbackError | null,
): string {
  if (!feedback) return '';
  if (feedback.kind === 'validation') {
    return adminValidationErrorMessage(translate, feedback.code);
  }
  const cause = feedback.cause;
  if (feedback.fallbackCode === 'account_operation' && cause && typeof cause === 'object'
    && 'status' in cause && cause.status === 409) {
    return translate('该账号已存在，请刷新列表后选择重置密码或恢复账号。', 'This account already exists. Refresh the list and choose Reset password or Restore account.');
  }
  return userFacingErrorMessage(
    feedback.cause,
    undefined,
    adminRequestErrorFallback(translate, feedback.fallbackCode),
  );
}

function adminFeedbackMessage(
  translate: Translate,
  code: AdminFeedbackMessageCode | null,
): string {
  switch (code) {
    case 'allowlist_restored_account_inactive':
      return translate(
        '白名单已恢复，但账号仍处于停用状态；请使用“恢复账号”设置新密码后再登录。',
        'Allowlist access was restored, but the account is still inactive. Use Restore account to set a new password before signing in.',
      );
    case 'allowlist_added':
      return translate(
        '邮箱已加入白名单，请由管理员直接创建账号。',
        'The email has been added to the allowlist. Create the account directly as an administrator.',
      );
    case 'account_restored':
      return translate(
        '账号已恢复并设置新密码。',
        'The account was restored with a new password.',
      );
    case 'account_created':
      return translate('授权账号已创建。', 'The authorized account has been created.');
    case 'password_reset':
      return translate(
        '密码已重置，该账号的已有登录已失效。',
        'The password has been reset and existing sessions for this account are now invalid.',
      );
    case 'account_deleted':
      return translate(
        '白名单授权已删除，账号已停用。',
        'The allowlist authorization was removed and the account was disabled.',
      );
    default:
      return '';
  }
}

export default function AdminPage() {
  const { translate } = useLanguage();
  const { user } = useAuthState();
  useEffect(() => {
    // Remove pre-session-scoped HR filters left by older releases as soon as
    // the admin surface is opened, even before the next logout boundary.
    clearLegacyAdminEmployeeViewPreferences(window.localStorage);
  }, []);
  const [createAdminAccount] = useCreateAdminAccountMutation();
  const [restoreAdminAccount] = useRestoreAdminAccountMutation();
  const [deleteAdminAccountMutation] = useDeleteAdminAccountMutation();
  const [resetAdminAccountPassword] = useResetAdminAccountPasswordMutation();
  const [updateAdminWhitelist] = useUpdateAdminWhitelistMutation();
  const [updateAdminEmployeeAccess, { isLoading: employeeAccessSaving }] = useUpdateAdminEmployeeAccessMutation();
  const [importEmployees] = useImportEmployeesMutation();
  const [upsertEmployees] = useUpsertEmployeesMutation();
  const [searchParams] = useSearchParams();
  const activeSection: AdminPageSection = searchParams.get('section') === 'usage'
    ? 'exports'
    : searchParams.get('section') === 'knowledge'
      ? 'knowledge'
      : searchParams.get('section') === 'employees'
        ? 'employees'
        : searchParams.get('section') === 'accounts'
          ? 'accounts'
          : 'overview';
  const {
    data: accountsResult,
    isLoading: accountsLoading,
    isFetching: accountsFetching,
    error: accountQueryError,
    refetch: refetchAccounts,
  } = useGetAdminAccountsQuery(undefined, {
    skip: user?.role !== 'admin' || activeSection !== 'accounts',
  });
  const accounts = accountsResult?.items || [];
  const [accountFilter, setAccountFilter] = useState<AdminAccountFilter>('all');
  const [accountSearch, setAccountSearch] = useState('');
  const [mode, setMode] = useState<ProvisionMode>('account');
  const [provisionOpen, setProvisionOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordDialog, setPasswordDialog] = useState<PasswordDialogState | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');
  const [resetPasswordVisible, setResetPasswordVisible] = useState(false);
  const [passwordDialogError, setPasswordDialogError] = useState<AdminFeedbackError | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminAccount | null>(null);
  const [employeeAccessTarget, setEmployeeAccessTarget] = useState<AdminAccount | null>(null);
  const [employeeAccessMode, setEmployeeAccessMode] = useState<'all' | 'allowlist' | 'none'>('all');
  const [employeeAccessIds, setEmployeeAccessIds] = useState<string[]>([]);
  const [employeeAccessSearch, setEmployeeAccessSearch] = useState('');
  const [employeeAccessPermissions, setEmployeeAccessPermissions] = useState<string[]>([]);
  const [employeeAccessExpiresAt, setEmployeeAccessExpiresAt] = useState('');
  const [employeeAccessDraftSource, setEmployeeAccessDraftSource] = useState<AdminEmployeeAccess | null>(null);
  const [employeeAccessError, setEmployeeAccessError] = useState<string | null>(null);
  const [deleteDialogError, setDeleteDialogError] = useState<AdminFeedbackError | null>(null);
  const [activeAccountAction, setActiveAccountAction] = useState<string | null>(null);
  const [error, setError] = useState<AdminFeedbackError | null>(null);
  const [message, setMessage] = useState<AdminFeedbackMessageCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [employeeImportFile, setEmployeeImportFile] = useState<File | null>(null);
  const [employeeImportResult, setEmployeeImportResult] = useState<EmployeeImportResponse | null>(null);
  const [employeeImportError, setEmployeeImportError] = useState<unknown>(null);
  const [employeeRows, setEmployeeRows] = useState<EmployeeSheetRow[]>(() => [createEmployeeSheetRow()]);
  const [employeeSheetError, setEmployeeSheetError] = useState<string | null>(null);
  const [employeeSheetMessage, setEmployeeSheetMessage] = useState<string | null>(null);
  const [employeeVisibleColumnKeys, setEmployeeVisibleColumnKeys] = useState<string[]>(readEmployeeColumnKeys);
  const [employeeColumnsOpen, setEmployeeColumnsOpen] = useState(false);
  const [employeeQuery, setEmployeeQuery] = useState('');
  const [employeeSavedViewKey, setEmployeeSavedViewKey] = useState(readEmployeeSavedViewKey);
  const [employeeViewsOpen, setEmployeeViewsOpen] = useState(false);
  const [employeeCustomViews, setEmployeeCustomViews] = useState<EmployeeSavedViewDefinition[]>(readEmployeeSavedViews);
  const [employeeNewViewOpen, setEmployeeNewViewOpen] = useState(false);
  const [employeeNewViewName, setEmployeeNewViewName] = useState('');
  const [employeeFilters, setEmployeeFilters] = useState<EmployeeFilter[]>([]);
  const [employeeFilterOpen, setEmployeeFilterOpen] = useState(false);
  const [employeeFilterField, setEmployeeFilterField] = useState<EmployeeFilterKey | null>(null);
  const [employeeFilterOperator, setEmployeeFilterOperator] = useState<EmployeeFilterOperator>('equals');
  const [employeeFilterValue, setEmployeeFilterValue] = useState('');
  const [selectedEmployeeRowId, setSelectedEmployeeRowId] = useState<string | null>(null);
  const employeeImportInputRef = useRef<HTMLInputElement>(null);
  const employeeDetailCloseRef = useRef<HTMLButtonElement>(null);
  const employeeSheetHeadingRef = useRef<HTMLHeadingElement>(null);
  const employeeDraftDirtyRef = useRef(false);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const deleteCancelRef = useRef<HTMLButtonElement>(null);
  const accountListHeadingRef = useRef<HTMLHeadingElement>(null);
  const loadingAccounts = accountsLoading || accountsFetching;
  const {
    currentData: employeeAccessResult,
    isFetching: employeeAccessLoading,
    error: employeeAccessQueryError,
    refetch: refetchEmployeeAccess,
  } = useGetAdminEmployeeAccessQuery(employeeAccessTarget?.email || '', {
    skip: !employeeAccessTarget,
    refetchOnMountOrArgChange: true,
  });
  const employeeAccessTargetEmail = employeeAccessTarget
    ? normalizedAdminEmail(employeeAccessTarget.email)
    : undefined;
  const verifiedEmployeeAccess = currentAdminEmployeeAccess(
    employeeAccessTargetEmail,
    employeeAccessResult,
    employeeAccessLoading,
    employeeAccessQueryError,
  );
  const employeeAccessReady = verifiedEmployeeAccess != null
    && employeeAccessDraftSource === verifiedEmployeeAccess;
  const employeeAccessLoadError = employeeAccessQueryError != null
    || (employeeAccessResult != null && !employeeAccessLoading && verifiedEmployeeAccess == null);
  useEffect(() => {
    if (!verifiedEmployeeAccess || employeeAccessDraftSource === verifiedEmployeeAccess) return;
    setEmployeeAccessMode(verifiedEmployeeAccess.scope_mode);
    setEmployeeAccessIds(verifiedEmployeeAccess.employee_ids);
    setEmployeeAccessPermissions(verifiedEmployeeAccess.permissions);
    setEmployeeAccessExpiresAt(toLocalDateTimeInput(verifiedEmployeeAccess.expires_at));
    setEmployeeAccessDraftSource(verifiedEmployeeAccess);
    setEmployeeAccessError(null);
  }, [verifiedEmployeeAccess, employeeAccessDraftSource]);
  const shouldLoadEmployees = user?.role === 'admin'
    && (activeSection === 'employees' || Boolean(employeeAccessTarget));
  const {
    data: employeeCatalogResult,
    isLoading: employeeCatalogLoading,
    isFetching: employeeCatalogFetching,
    error: employeeCatalogError,
    refetch: refetchEmployees,
  } = useSearchEmployeesQuery('', { skip: !shouldLoadEmployees });
  const employeeCatalogStatus: AccountCatalogStatus = !shouldLoadEmployees
    ? 'idle'
    : employeeCatalogLoading || employeeCatalogFetching
      ? 'loading'
      : employeeCatalogError
        ? 'error'
        : employeeCatalogResult
          ? 'ready'
          : 'idle';

  const employeeAccessOptions = useMemo(() => {
    const query = employeeAccessSearch.trim();
    return (employeeCatalogResult?.items || []).filter((employee) => {
      return adminFuzzySearchMatches(query, [
        employee.employee_id,
        employee.employee_alias,
        employee.name,
        employee.department,
        employee.role,
        employee.manager,
        employee.profile_text,
        employee.profile,
      ]);
    });
  }, [employeeAccessSearch, employeeCatalogResult?.items]);

  const employeeAccessVisibleIds = useMemo(
    () => employeeAccessOptions
      .map((employee) => String(employee.employee_id || '').trim())
      .filter(Boolean),
    [employeeAccessOptions],
  );

  const employeeAccessAllVisibleSelected = employeeAccessVisibleIds.length > 0
    && employeeAccessVisibleIds.every((employeeId) => employeeAccessIds.includes(employeeId));

  useEffect(() => {
    if (!shouldLoadEmployees || !employeeCatalogResult || employeeDraftDirtyRef.current) return;
    const rows = (employeeCatalogResult.items || []).map(employeeRecordToSheetRow);
    setEmployeeRows(rows.length ? rows : [createEmployeeSheetRow()]);
    setSelectedEmployeeRowId(null);
  }, [employeeCatalogResult, shouldLoadEmployees]);

  const loadEmployees = useCallback(() => {
    employeeDraftDirtyRef.current = false;
    setEmployeeSheetError(null);
    void refetchEmployees();
  }, [refetchEmployees]);

  const filteredAccounts = useMemo(() => {
    const query = accountSearch.trim();
    return accounts.filter((account) => {
      if (!adminAccountMatchesFilter(account, accountFilter)) return false;
      return adminFuzzySearchMatches(query, [
        account.email,
        account.display_name,
        account.department,
        account.company,
        account.role,
      ]);
    });
  }, [accountFilter, accountSearch, accounts]);

  const employeeSavedViews = useMemo(
    () => [...EMPLOYEE_SAVED_VIEW_DEFINITIONS, ...employeeCustomViews],
    [employeeCustomViews],
  );

  const activeEmployeeSavedView = useMemo(
    () => employeeSavedViews.find((view) => view.key === employeeSavedViewKey)
      || EMPLOYEE_SAVED_VIEW_DEFINITIONS[0],
    [employeeSavedViewKey, employeeSavedViews],
  );

  const employeeFilterOptions = useMemo(() => {
    const options = new Map<EmployeeFilterKey, string[]>();
    EMPLOYEE_FILTER_FIELDS.forEach((field) => {
      const values = new Set(
        employeeRows
          .filter((row) => employeeRowMatchesSavedView(row, activeEmployeeSavedView.key))
          .map((row) => employeeSheetCell(row, field.key).trim())
          .filter(Boolean),
      );
      options.set(field.key, [...values].sort((left, right) => left.localeCompare(right)));
    });
    return options;
  }, [activeEmployeeSavedView.key, employeeRows]);

  const visibleEmployeeColumns = useMemo(
    () => EMPLOYEE_SHEET_COLUMNS.filter((column) => employeeVisibleColumnKeys.includes(column.key)),
    [employeeVisibleColumnKeys],
  );

  const visibleEmployeeRows = useMemo(() => {
    const query = employeeQuery.trim();
    return employeeRows.filter((row) => {
      if (!employeeRowMatchesSavedView(row, activeEmployeeSavedView.key)) return false;
      const matchesFilters = employeeFilters.every((filter) => {
        const actual = employeeSheetCell(row, filter.key).trim();
        if (filter.operator === 'contains') return actual.toLowerCase().includes(filter.value.toLowerCase());
        if (filter.operator === 'equals') return actual.toLowerCase() === filter.value.toLowerCase();
        const actualNumber = Number(actual);
        const targetNumber = Number(filter.value);
        if (!Number.isFinite(actualNumber) || !Number.isFinite(targetNumber)) return false;
        return filter.operator === 'lte' ? actualNumber <= targetNumber : actualNumber >= targetNumber;
      });
      if (!matchesFilters) return false;
      return adminFuzzySearchMatches(query, [
        row.employee_id,
        row.employee_alias,
        row.name,
        row.department,
        row.role,
        row.manager,
        row.profile_text,
        ...Object.values(row.profile),
      ]);
    });
  }, [activeEmployeeSavedView.key, employeeFilters, employeeQuery, employeeRows]);

  const selectedEmployeeRow = useMemo(
    () => employeeRows.find((row) => row.rowId === selectedEmployeeRowId) || null,
    [employeeRows, selectedEmployeeRowId],
  );

  useEffect(() => {
    try {
      window.localStorage.setItem(ADMIN_EMPLOYEE_COLUMN_STORAGE_KEY, JSON.stringify(employeeVisibleColumnKeys));
    } catch {
      // Column preferences are optional and should never block the editor.
    }
  }, [employeeVisibleColumnKeys]);

  useEffect(() => {
    try {
      window.sessionStorage.setItem(ADMIN_EMPLOYEE_SAVED_VIEWS_SESSION_KEY, JSON.stringify(employeeCustomViews));
    } catch {
      // Session-only saved views are a local convenience and should never block editing.
    }
  }, [employeeCustomViews]);

  useEffect(() => {
    try {
      window.sessionStorage.setItem(ADMIN_EMPLOYEE_ACTIVE_VIEW_SESSION_KEY, employeeSavedViewKey);
    } catch {
      // View selection is a local convenience and should not block editing.
    }
  }, [employeeSavedViewKey]);

  useEffect(() => {
    if (selectedEmployeeRowId && !selectedEmployeeRow) setSelectedEmployeeRowId(null);
  }, [selectedEmployeeRow, selectedEmployeeRowId]);

  useEffect(() => {
    if (activeSection !== 'employees') {
      setSelectedEmployeeRowId(null);
      setEmployeeColumnsOpen(false);
      setEmployeeViewsOpen(false);
    }
  }, [activeSection]);

  const registeredCount = useMemo(
    () => accounts.filter((account) => account.registered).length,
    [accounts],
  );
  const enabledCount = useMemo(
    () => accounts.filter(canAdminAccountLogin).length,
    [accounts],
  );
  const pendingCount = accounts.length - registeredCount;
  const disabledCount = useMemo(
    () => accounts.filter(isDisabledAdminAccount).length,
    [accounts],
  );

  const closePasswordDialog = useCallback(() => {
    setPasswordDialog(null);
    setResetPassword('');
    setResetConfirmPassword('');
    setResetPasswordVisible(false);
    setPasswordDialogError(null);
  }, []);

  const closeDeleteDialog = useCallback(() => {
    setDeleteTarget(null);
    setDeleteDialogError(null);
  }, []);

  const closeEmployeeDetail = useCallback(() => {
    setSelectedEmployeeRowId(null);
  }, []);

  const passwordDialogRef = useDialogFocus<HTMLFormElement, HTMLInputElement>({
    active: Boolean(passwordDialog),
    closeDisabled: busy,
    initialFocusRef: passwordInputRef,
    onClose: closePasswordDialog,
  });
  const deleteDialogRef = useDialogFocus<HTMLElement, HTMLButtonElement>({
    active: Boolean(deleteTarget),
    closeDisabled: busy,
    initialFocusRef: deleteCancelRef,
    onClose: closeDeleteDialog,
    returnFocusFallbackRef: accountListHeadingRef,
  });
  const employeeDetailRef = useDialogFocus<HTMLElement, HTMLButtonElement>({
    active: Boolean(selectedEmployeeRow),
    closeDisabled: busy,
    initialFocusRef: employeeDetailCloseRef,
    onClose: closeEmployeeDetail,
    returnFocusFallbackRef: employeeSheetHeadingRef,
  });

  const accountQueryErrorMessage = accountQueryError == null
    ? ''
    : adminAccountQueryErrorMessage(translate, accountQueryError);
  const accountActionErrorMessage = adminFeedbackErrorMessage(translate, error);
  const accountFeedbackError = accountActionErrorMessage || accountQueryErrorMessage;
  const accountFeedbackMessage = adminFeedbackMessage(translate, message);
  const passwordDialogErrorMessage = adminFeedbackErrorMessage(translate, passwordDialogError);
  const deleteDialogErrorMessage = adminFeedbackErrorMessage(translate, deleteDialogError);
  const employeeImportIssues = extractEmployeeImportIssues(employeeImportError);

  if (user?.role !== 'admin') return <RouteRedirect to="/" />;

  const submitProvision = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || loadingAccounts) return;
    setError(null);
    setMessage(null);
    if (mode === 'account') {
      const existingAccount = accounts.find(
        (account) => normalizedAdminEmail(account.email) === normalizedAdminEmail(email),
      );
      if (existingAccount?.registered) {
        setError({
          kind: 'validation',
          code: isInactiveRegisteredAccount(existingAccount) ? 'account_requires_restore' : 'account_exists',
        });
        return;
      }
      const validationError = validateAdminPassword(password, email);
      if (validationError) {
        setError({ kind: 'validation', code: validationError });
        return;
      }
      if (password !== confirmPassword) {
        setError({ kind: 'validation', code: 'password_mismatch' });
        return;
      }
    }
    setBusy(true);
    setActiveAccountAction('provision');
    try {
      if (mode === 'whitelist') {
        const updatedAccount = await updateAdminWhitelist({ email, enabled: true }).unwrap();
        if (isInactiveRegisteredAccount(updatedAccount)) {
          setMessage('allowlist_restored_account_inactive');
        } else {
          setMessage('allowlist_added');
        }
      } else {
        await createAdminAccount({
          email,
          password,
          displayName: displayName || undefined,
        }).unwrap();
        setMessage('account_created');
      }
      setEmail('');
      setDisplayName('');
      setPassword('');
      setConfirmPassword('');
    } catch (err) {
      setError({ kind: 'request', cause: err, fallbackCode: 'account_operation' });
    } finally {
      setBusy(false);
      setActiveAccountAction(null);
    }
  };

  const openPasswordDialog = (account: AdminAccount, dialogMode: PasswordDialogMode) => {
    setPasswordDialog({ account, mode: dialogMode });
    setResetPassword('');
    setResetConfirmPassword('');
    setResetPasswordVisible(false);
    setPasswordDialogError(null);
    setError(null);
    setMessage(null);
  };

  const submitAccountPassword = async (event: FormEvent) => {
    event.preventDefault();
    if (!passwordDialog || busy) return;
    setPasswordDialogError(null);
    setMessage(null);
    const { account, mode: dialogMode } = passwordDialog;
    const validationError = validateAdminPassword(resetPassword, account.email);
    if (validationError) {
      setPasswordDialogError({ kind: 'validation', code: validationError });
      return;
    }
    if (resetPassword !== resetConfirmPassword) {
      setPasswordDialogError({ kind: 'validation', code: 'password_mismatch' });
      return;
    }
    const actionPrefix = dialogMode === 'restore' ? 'restore' : 'reset';
    setBusy(true);
    setActiveAccountAction(`${actionPrefix}:${account.email}`);
    try {
      if (dialogMode === 'restore') {
        await restoreAdminAccount({
          email: account.email,
          password: resetPassword,
        }).unwrap();
      } else {
        await resetAdminAccountPassword({
          email: account.email,
          password: resetPassword,
        }).unwrap();
      }
      closePasswordDialog();
      setMessage(dialogMode === 'restore'
        ? 'account_restored'
        : 'password_reset');
    } catch (err) {
      setPasswordDialogError({
        kind: 'request',
        cause: err,
        fallbackCode: dialogMode === 'restore' ? 'account_restore' : 'password_reset',
      });
    } finally {
      setBusy(false);
      setActiveAccountAction(null);
    }
  };

  const deleteAccount = async (account: AdminAccount) => {
    if (busy) return;
    setError(null);
    setMessage(null);
    setDeleteDialogError(null);
    setBusy(true);
    setActiveAccountAction(`delete:${account.email}`);
    try {
      await deleteAdminAccountMutation(account.email).unwrap();
      closeDeleteDialog();
      setMessage('account_deleted');
    } catch (err) {
      setDeleteDialogError({ kind: 'request', cause: err, fallbackCode: 'account_delete' });
    } finally {
      setBusy(false);
      setActiveAccountAction(null);
    }
  };

  const toggleWhitelist = async (account: AdminAccount) => {
    if (busy || loadingAccounts || isInactiveRegisteredAccount(account)) return;
    setError(null);
    setMessage(null);
    setBusy(true);
    setActiveAccountAction(`toggle:${account.email}`);
    try {
      await updateAdminWhitelist({
        email: account.email,
        enabled: !account.whitelist_enabled,
      }).unwrap();
    } catch (err) {
      setError({ kind: 'request', cause: err, fallbackCode: 'allowlist_update' });
    } finally {
      setBusy(false);
      setActiveAccountAction(null);
    }
  };

  const openEmployeeAccessDialog = (account: AdminAccount) => {
    setEmployeeAccessDraftSource(null);
    setEmployeeAccessTarget(account);
    setEmployeeAccessSearch('');
    setEmployeeAccessError(null);
  };

  const saveEmployeeAccess = async () => {
    if (!employeeAccessTarget || !employeeAccessReady || employeeAccessSaving) return;
    if (employeeAccessMode === 'allowlist' && employeeAccessIds.length === 0) {
      setEmployeeAccessError(translate('指定员工范围至少需要选择一名员工。', 'Select at least one employee for an allowlist.'));
      return;
    }
    setEmployeeAccessError(null);
    try {
      await updateAdminEmployeeAccess({
        email: employeeAccessTarget.email,
        scope_mode: employeeAccessMode,
        employee_ids: employeeAccessIds,
        permissions: employeeAccessPermissions,
        expires_at: toUtcExpiry(employeeAccessExpiresAt),
      }).unwrap();
      setEmployeeAccessTarget(null);
    } catch (err) {
      setEmployeeAccessError(userFacingErrorMessage(
        err,
        undefined,
        translate('保存员工范围和权限失败，请稍后重试。', 'Unable to save employee scope and permissions.'),
      ));
    }
  };

  const importEmployeeData = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!employeeImportFile || busy) return;
    setBusy(true);
    setActiveAccountAction('employee-import');
    setEmployeeImportError(null);
    setEmployeeImportResult(null);
    try {
      const result = await importEmployees(employeeImportFile).unwrap();
      setEmployeeImportResult(result);
      loadEmployees();
      setEmployeeImportFile(null);
      if (employeeImportInputRef.current) employeeImportInputRef.current.value = '';
    } catch (importError) {
      setEmployeeImportError(importError);
    } finally {
      setBusy(false);
      setActiveAccountAction(null);
    }
  };

  const updateEmployeeSheetCell = (rowId: string, key: string, value: string) => {
    employeeDraftDirtyRef.current = true;
    setEmployeeRows((current) => current.map((row) => {
      if (row.rowId !== rowId) return row;
      if (key.startsWith('profile.')) {
        return {
          ...row,
          profile: { ...row.profile, [key.slice('profile.'.length)]: value },
        };
      }
      return { ...row, [key]: value } as EmployeeSheetRow;
    }));
    setEmployeeSheetError(null);
    setEmployeeSheetMessage(null);
  };

  const toggleEmployeeColumn = (key: string) => {
    if (key === 'employee_id' || key === 'name') return;
    setEmployeeVisibleColumnKeys((current) => (
      current.includes(key)
        ? current.filter((columnKey) => columnKey !== key)
        : [...current, key]
    ));
  };

  const applyEmployeeSavedView = (view: EmployeeSavedViewDefinition) => {
    const required = ['employee_id', 'name'];
    const columnKeys = [...required, ...view.columnKeys.filter((key) => !required.includes(key))];
    setEmployeeSavedViewKey(view.key);
    setEmployeeVisibleColumnKeys(columnKeys);
    setEmployeeFilters(view.filters || []);
    setEmployeeQuery('');
    setEmployeeNewViewOpen(false);
    setEmployeeViewsOpen(false);
    setEmployeeFilterOpen(false);
    setEmployeeFilterField(null);
    setEmployeeFilterValue('');
  };

  const openEmployeeColumnFilter = (key: EmployeeFilterKey) => {
    const current = employeeFilters.find((filter) => filter.key === key);
    setEmployeeColumnsOpen(false);
    setEmployeeFilterField(key);
    setEmployeeFilterValue(current?.value || '');
    setEmployeeFilterOperator(current?.operator || (key === 'profile.performance_rating' ? 'equals' : 'contains'));
    setEmployeeFilterOpen(true);
  };

  const toggleEmployeeColumns = () => {
    setEmployeeFilterOpen(false);
    setEmployeeFilterField(null);
    setEmployeeFilterValue('');
    setEmployeeFilterOperator('equals');
    setEmployeeColumnsOpen((current) => !current);
  };

  const addEmployeeFilter = (valueOverride?: string) => {
    const value = (valueOverride ?? employeeFilterValue).trim();
    if (!employeeFilterField || !value) return;
    const operator = employeeFilterField === 'profile.performance_rating' ? employeeFilterOperator : 'contains';
    const filter: EmployeeFilter = {
      key: employeeFilterField,
      operator,
      value,
    };
    setEmployeeFilters((current) => [...current.filter((item) => item.key !== filter.key), filter]);
    setEmployeeFilterOpen(false);
    setEmployeeFilterField(null);
    setEmployeeFilterValue('');
    setEmployeeFilterOperator('equals');
  };

  const removeEmployeeFilter = (key: EmployeeFilterKey) => {
    setEmployeeFilters((current) => current.filter((item) => item.key !== key));
  };

  const saveEmployeeCustomView = () => {
    const name = employeeNewViewName.trim();
    if (!name) return;
    const view: EmployeeSavedViewDefinition = {
      key: `custom-${Date.now()}`,
      label: name,
      english: name,
      columnKeys: employeeVisibleColumnKeys,
      filters: employeeFilters,
    };
    setEmployeeCustomViews((current) => [...current, view]);
    setEmployeeSavedViewKey(view.key);
    setEmployeeNewViewName('');
    setEmployeeNewViewOpen(false);
  };

  const resetEmployeeColumns = () => {
    applyEmployeeSavedView(EMPLOYEE_SAVED_VIEW_DEFINITIONS[0]);
  };

  const openEmployeeDetail = (rowId: string) => {
    setSelectedEmployeeRowId(rowId);
    setEmployeeColumnsOpen(false);
  };

  const addEmployeeSheetRow = () => {
    const row = createEmployeeSheetRow();
    employeeDraftDirtyRef.current = true;
    setEmployeeRows((current) => [...current, row]);
    setSelectedEmployeeRowId(row.rowId);
    setEmployeeSheetError(null);
    setEmployeeSheetMessage(null);
  };

  const duplicateEmployeeSheetRow = (row: EmployeeSheetRow) => {
    const copyRow = createEmployeeSheetRow({ ...row, employee_id: `${row.employee_id.trim()}-copy` });
    employeeDraftDirtyRef.current = true;
    setEmployeeRows((current) => {
      const index = current.findIndex((item) => item.rowId === row.rowId);
      return [...current.slice(0, index + 1), copyRow, ...current.slice(index + 1)];
    });
    setSelectedEmployeeRowId(copyRow.rowId);
    setEmployeeSheetError(null);
    setEmployeeSheetMessage(null);
  };

  const removeEmployeeSheetRow = (rowId: string) => {
    employeeDraftDirtyRef.current = true;
    setEmployeeRows((current) => {
      const next = current.filter((row) => row.rowId !== rowId);
      return next.length ? next : [createEmployeeSheetRow()];
    });
    if (selectedEmployeeRowId === rowId) setSelectedEmployeeRowId(null);
    setEmployeeSheetError(null);
    setEmployeeSheetMessage(null);
  };

  const clearEmployeeSheet = () => {
    employeeDraftDirtyRef.current = true;
    setEmployeeRows([createEmployeeSheetRow()]);
    setSelectedEmployeeRowId(null);
    setEmployeeSheetError(null);
    setEmployeeSheetMessage(null);
  };

  const saveEmployeeSheet = async () => {
    if (busy) return;
    const rowsToSave = employeeRows.filter(employeeSheetRowHasData);
    if (!rowsToSave.length) {
      setEmployeeSheetError(translate('至少填写一条员工记录。', 'Add at least one employee row before saving.'));
      return;
    }
    const invalidRows = rowsToSave.filter((row) => !row.employee_id.trim());
    if (invalidRows.length) {
      setEmployeeSheetError(translate('每条记录都必须填写员工 ID。', 'Every employee row must include an employee ID.'));
      return;
    }
    const ids = rowsToSave.map((row) => row.employee_id.trim().toLowerCase());
    if (new Set(ids).size !== ids.length) {
      setEmployeeSheetError(translate('员工 ID 不能重复。', 'Employee IDs must be unique.'));
      return;
    }

    setBusy(true);
    setActiveAccountAction('employee-sheet-save');
    setEmployeeSheetError(null);
    setEmployeeSheetMessage(null);
    try {
      const selectedEmployeeId = selectedEmployeeRow?.employee_id.trim().toLowerCase() || '';
      const savedRecords = await upsertEmployees(rowsToSave.map(employeeSheetRowToPayload)).unwrap();
      const nextRows = savedRecords.map(employeeRecordToSheetRow);
      setEmployeeRows(nextRows);
      employeeDraftDirtyRef.current = false;
      setSelectedEmployeeRowId(selectedEmployeeId
        ? nextRows.find((row) => row.employee_id.trim().toLowerCase() === selectedEmployeeId)?.rowId || null
        : null);
      setEmployeeSheetMessage(
        translatedTemplate(
          translate,
          '已保存 {count} 条员工记录。',
          '{count} employee records saved.',
          { count: savedRecords.length },
        ),
      );
    } catch (saveError) {
      setEmployeeSheetError(userFacingErrorMessage(
        saveError,
        undefined,
        translate('员工数据保存失败。', 'Employee records could not be saved.'),
      ));
    } finally {
      setBusy(false);
      setActiveAccountAction(null);
    }
  };

  const handleEmployeeSheetPaste = (event: ReactClipboardEvent<HTMLDivElement>) => {
    const text = event.clipboardData.getData('text/plain');
    if (!text.includes('\t') && !text.includes('\n')) return;
    const lines = text.trim().split(/\r?\n/u).filter(Boolean);
    if (!lines.length) return;
    event.preventDefault();
    const firstRow = lines[0].split('\t').map((cell) => cell.trim());
    const normalizedHeaders = firstRow.map((cell) => cell.toLowerCase());
    const hasHeader = normalizedHeaders.some((header) => (
      EMPLOYEE_SHEET_COLUMNS.some((column) => (
        header === column.key.toLowerCase() || header === column.english.toLowerCase() || header === column.label.toLowerCase()
      ))
    ));
    const columns = hasHeader
      ? firstRow.map((header) => EMPLOYEE_SHEET_COLUMNS.find((column) => (
        header.toLowerCase() === column.key.toLowerCase()
        || header.toLowerCase() === column.english.toLowerCase()
        || header === column.label
      ))?.key || '')
      : EMPLOYEE_SHEET_COLUMNS.map((column) => column.key);
    const dataLines = hasHeader ? lines.slice(1) : lines;
    const pastedRows = dataLines.map((line) => {
      const row = createEmployeeSheetRow();
      line.split('\t').forEach((value, index) => {
        const key = columns[index];
        if (key) {
          if (key.startsWith('profile.')) row.profile[key.slice('profile.'.length)] = value;
          else (row as unknown as Record<string, string>)[key] = value;
        }
      });
      return row;
    }).filter(employeeSheetRowHasData);
    if (!pastedRows.length) return;
    employeeDraftDirtyRef.current = true;
    setEmployeeRows((current) => [
      ...current.filter(employeeSheetRowHasData),
      ...pastedRows,
    ]);
    setEmployeeSheetError(null);
    setEmployeeSheetMessage(
      translatedTemplate(
        translate,
        '已粘贴 {count} 条草稿记录。',
        '{count} draft rows pasted.',
        { count: pastedRows.length },
      ),
    );
  };

  const activeEmployeeFilterOptions = employeeFilterField
    ? employeeFilterOptions.get(employeeFilterField) || []
    : [];
  const matchingEmployeeFilterOptions = employeeFilterValue.trim()
    ? activeEmployeeFilterOptions.filter((value) => value.toLowerCase().includes(employeeFilterValue.trim().toLowerCase()))
    : activeEmployeeFilterOptions;
  const adminPageContextValue = {
    accountListHeadingRef, translate, translatedTemplate, filteredAccounts, accounts,
    MaterialFilledButton, provisionOpen, setProvisionOpen, Plus, submitProvision, mode, setMode,
    MaterialOutlinedTextField, email, setEmail, displayName, setDisplayName, password, setPassword,
    confirmPassword, setConfirmPassword, busy, loadingAccounts, activeAccountAction,
    MaterialFilterChip, accountFilter, setAccountFilter, registeredCount, enabledCount, pendingCount,
    disabledCount, accountSearch, setAccountSearch, Search, X, isInactiveRegisteredAccount,
    isAdminAccessExpired, canAdminAccountLogin, normalizedAdminEmail, Link, MaterialSwitch,
    toggleWhitelist, MaterialIconButton, openEmployeeAccessDialog, openPasswordDialog,
    setDeleteTarget, setDeleteDialogError, setError, setMessage, LoaderCircle, KeyRound, Trash2,
    accountQueryError, formatAccessExpiry, passwordDialog, passwordDialogRef, passwordInputRef, closePasswordDialog,
    submitAccountPassword, resetPassword, setResetPassword, resetPasswordVisible, setResetPasswordVisible,
    resetConfirmPassword, setResetConfirmPassword, passwordDialogErrorMessage, employeeAccessTarget,
    employeeAccessSaving, setEmployeeAccessTarget, employeeAccessMode, setEmployeeAccessMode,
    employeeAccessExpiresAt, setEmployeeAccessExpiresAt, employeeAccessIds, setEmployeeAccessIds,
    employeeAccessSearch, setEmployeeAccessSearch, employeeAccessAllVisibleSelected, employeeAccessVisibleIds,
    employeeAccessOptions, employeeAccessLoading, employeeAccessReady, employeeAccessLoadError,
    refetchEmployeeAccess, saveEmployeeAccess, employeeAccessError,
    employeeCatalogResult, deleteTarget, closeDeleteDialog, deleteDialogRef, deleteDialogErrorMessage,
    deleteAccount, deleteCancelRef, AlertTriangle, EyeOff,
    employeeSheetHeadingRef, visibleEmployeeRows, visibleEmployeeColumns, employeeRows, employeeViewsOpen, setEmployeeViewsOpen,
    activeEmployeeSavedView, employeeSavedViews, employeeSavedViewKey, applyEmployeeSavedView,
    setEmployeeNewViewOpen, employeeNewViewOpen, saveEmployeeCustomView, employeeNewViewName,
    setEmployeeNewViewName, employeeQuery, setEmployeeQuery, addEmployeeSheetRow, employeeCatalogStatus,
    employeeCatalogLoading, loadEmployees, saveEmployeeSheet, clearEmployeeSheet, employeeCatalogError,
    employeeSheetError, employeeSheetMessage, handleEmployeeSheetPaste, employeeColumnsOpen,
    setEmployeeColumnsOpen, toggleEmployeeColumns, EMPLOYEE_SHEET_COLUMNS, employeeVisibleColumnKeys,
    toggleEmployeeColumn, resetEmployeeColumns, employeeFilters, setEmployeeFilters, EMPLOYEE_FILTER_FIELDS, employeeFilterField,
    setEmployeeFilterField, employeeFilterValue, setEmployeeFilterValue, employeeFilterOperator,
    setEmployeeFilterOperator, employeeFilterOptions, matchingEmployeeFilterOptions,
    activeEmployeeFilterOptions, addEmployeeFilter, removeEmployeeFilter, setEmployeeFilterOpen,
    employeeFilterOpen, openEmployeeColumnFilter, employeeSheetColumnClass, openEmployeeDetail,
    employeeSheetCell, updateEmployeeSheetCell, selectedEmployeeRowId, selectedEmployeeRow,
    employeeDetailRef, employeeDetailCloseRef, closeEmployeeDetail, EMPLOYEE_DETAIL_GROUPS,
    duplicateEmployeeSheetRow, removeEmployeeSheetRow, employeeSheetSummary,
    employeeImportFile, setEmployeeImportFile, employeeImportInputRef, importEmployeeData, employeeImportError,
    employeeImportIssues, setEmployeeImportError, setEmployeeImportResult, employeeImportResult,
    userFacingErrorMessage,
  };

  return (
    <main className={`admin-page ${styles.scope} ${usageStyles.scope} ${exportStyles.scope} ${accountStyles.scope} ${employeeStyles.scope} ${materialStyles.scope}`}>
      <AdminHeader
        title={translate('管理平台', 'Administration')}
        activeSection={activeSection}
        showWorkflowTesting
      />

      <div className="admin-shell" data-admin-section={activeSection}>
        <AdminPageContext.Provider value={adminPageContextValue}>
        {activeSection === 'accounts' && (accountFeedbackError || accountFeedbackMessage) && (
          <div
            className={accountFeedbackError ? 'auth-error admin-feedback' : 'auth-success admin-feedback'}
            role={accountFeedbackError ? 'alert' : 'status'}
          >
            {accountFeedbackError || accountFeedbackMessage}
            {accountQueryError && (
              <button
                className="btn btn-secondary admin-feedback-retry"
                type="button"
                disabled={loadingAccounts}
                onClick={() => void refetchAccounts()}
              >
                {loadingAccounts
                  ? translate('读取中', 'Loading')
                  : translate('重新读取', 'Retry')}
              </button>
            )}
          </div>
        )}

        {activeSection === 'overview' ? (
          <Suspense fallback={<AdminSectionFallback label={translate('正在加载概览…', 'Loading overview…')} />}>
            <AdminOverviewPanel />
          </Suspense>
        ) : activeSection === 'accounts' ? (
          <Suspense fallback={<AdminSectionFallback label={translate('正在加载账号…', 'Loading accounts…')} />}><AdminAccountsSection /></Suspense>
        ) : activeSection === 'employees' ? (
          <Suspense fallback={<AdminSectionFallback label={translate('正在加载员工…', 'Loading employees…')} />}><AdminEmployeesSection /></Suspense>
        ) : activeSection === 'knowledge' ? (
          <Suspense fallback={<AdminSectionFallback label={translate('正在加载知识库…', 'Loading knowledge base…')} />}>
            <AdminKnowledgeBasePanel />
          </Suspense>
        ) : (
          <section
            id="admin-panel-exports"
            className="admin-export-workspace"
            role="tabpanel"
            aria-labelledby="admin-nav-exports"
          >
            <Suspense fallback={<AdminSectionFallback label={translate('正在加载导出工具…', 'Loading export tools…')} />}>
              <AdminExportPanel busy={busy} />
            </Suspense>
          </section>
        )}
          {(passwordDialog || employeeAccessTarget || deleteTarget) && (
            <Suspense fallback={null}>
              <AdminAccountDialogs />
            </Suspense>
          )}
        </AdminPageContext.Provider>
      </div>

    </main>
  );
}
