import { baseApi } from '../../app/store/baseApi';
import type {
  AdminAccount,
  AdminEmployeeAccess,
  AdminAccountsResponse,
  AdminPermissionDefinition,
  AdminPromptSource,
  AdminDataMaterialSource,
  AdminOrganizationTreeResponse,
  AdminExportConversationListResponse,
  AdminUsageSessionDetail,
  AuthResponse,
} from './types';

interface AdminAccountAttributes {
  department?: string | null;
  company?: string | null;
}

interface CreateAdminAccountRequest {
  email: string;
  password: string;
  displayName?: string;
}

interface ResetAdminPasswordRequest {
  email: string;
  password: string;
}

/** Administrator catalog queries and account mutations. */
export const adminApi = baseApi.injectEndpoints({
  endpoints: (build) => ({
    getAdminAccounts: build.query<AdminAccountsResponse, void>({
      query: () => '/auth/admin/accounts',
      providesTags: (result) => [
        // Account administration is a server-state concern of the admin
        // feature. Keep its cache tags separate from the authenticated
        // administrator's own profile (`Auth/profile`) so an account list
        // refresh cannot invalidate unrelated auth queries.
        { type: 'Admin' as const, id: 'admin-accounts' },
        ...(result?.items || []).map((account) => ({ type: 'Admin' as const, id: `account:${account.email}` })),
      ],
    }),
    getAdminEmployeeAccess: build.query<AdminEmployeeAccess, string>({
      query: (email) => `/auth/admin/accounts/${encodeURIComponent(email)}/employee-access`,
      providesTags: (_result, _error, email) => [{ type: 'Admin', id: `employee-access:${email}` }],
    }),
    updateAdminEmployeeAccess: build.mutation<AdminEmployeeAccess, {
      email: string;
      scope_mode: 'all' | 'allowlist' | 'none';
      employee_ids: string[];
      permissions: string[];
      expires_at: string | null;
    }>({
      query: ({ email, ...body }) => ({
        url: `/auth/admin/accounts/${encodeURIComponent(email)}/employee-access`,
        method: 'PUT',
        timeout: 60_000,
        body,
      }),
      invalidatesTags: (_result, _error, { email }) => [
        { type: 'Admin', id: 'admin-accounts' },
        { type: 'Admin', id: `employee-access:${email}` },
        { type: 'Admin', id: `account:${email}` },
      ],
    }),
    getAdminPermissionCatalog: build.query<{ items: AdminPermissionDefinition[] }, void>({
      query: () => '/auth/admin/permission-catalog',
      providesTags: [{ type: 'Admin', id: 'permission-catalog' }],
    }),
    getAdminPromptSource: build.query<AdminPromptSource, string>({
      query: (promptId) => `/admin/prompts/${encodeURIComponent(promptId)}`,
      providesTags: (_result, _error, promptId) => [{ type: 'Admin', id: `prompt:${promptId}` }],
    }),
    updateAdminPromptSource: build.mutation<AdminPromptSource, { promptId: string; content: string }>({
      query: ({ promptId, content }) => ({
        url: `/admin/prompts/${encodeURIComponent(promptId)}`,
        method: 'PUT',
        timeout: 60_000,
        body: { content },
      }),
      invalidatesTags: (_result, _error, { promptId }) => [{ type: 'Admin', id: `prompt:${promptId}` }],
    }),
    getAdminDataMaterialSource: build.query<AdminDataMaterialSource, string>({
      query: (materialId) => `/admin/data-materials/${encodeURIComponent(materialId)}`,
      providesTags: (_result, _error, materialId) => [{ type: 'Admin', id: `data-material:${materialId}` }],
    }),
    updateAdminDataMaterialSource: build.mutation<AdminDataMaterialSource, { materialId: string; content: string }>({
      query: ({ materialId, content }) => ({
        url: `/admin/data-materials/${encodeURIComponent(materialId)}`,
        method: 'PUT',
        timeout: 60_000,
        body: { content },
      }),
      invalidatesTags: (_result, _error, { materialId }) => [{ type: 'Admin', id: `data-material:${materialId}` }],
    }),
    getAdminOrganizationTree: build.query<AdminOrganizationTreeResponse, void>({
      query: () => '/admin/organization-units/tree',
      providesTags: [{ type: 'Admin', id: 'organization-tree' }],
    }),
    getExportConversations: build.query<AdminExportConversationListResponse, void>({
      query: () => '/admin/exports/user-content/sessions',
      providesTags: [{ type: 'Admin', id: 'export-conversations' }],
    }),
    getUsageSessionDetail: build.query<AdminUsageSessionDetail, string>({
      query: (sessionId) => `/admin/exports/user-content/sessions/${encodeURIComponent(sessionId)}`,
      providesTags: (_result, _error, sessionId) => [{ type: 'Admin', id: `usage-session:${sessionId}` }],
    }),
    updateAdminAccountAttributes: build.mutation<AdminAccount, { email: string; attributes: AdminAccountAttributes }>({
      query: ({ email, attributes }) => ({
        url: `/auth/admin/accounts/${encodeURIComponent(email)}/attributes`,
        method: 'PATCH',
        timeout: 60_000,
        body: {
          department: attributes.department?.trim() || null,
          company: attributes.company?.trim() || null,
        },
      }),
      invalidatesTags: (_result, _error, { email }) => [
        { type: 'Admin', id: 'admin-accounts' },
        { type: 'Admin', id: `account:${email}` },
      ],
    }),
    createAdminAccount: build.mutation<AdminAccount, CreateAdminAccountRequest>({
      query: ({ email, password, displayName }) => ({
        url: '/auth/admin/accounts',
        method: 'POST',
        timeout: 60_000,
        body: { email, password, display_name: displayName || null },
      }),
      invalidatesTags: [{ type: 'Admin', id: 'admin-accounts' }],
    }),
    restoreAdminAccount: build.mutation<AdminAccount, ResetAdminPasswordRequest>({
      query: ({ email, password }) => ({
        url: `/auth/admin/accounts/${encodeURIComponent(email)}/restore`,
        method: 'POST',
        timeout: 60_000,
        body: { password },
      }),
      invalidatesTags: (_result, _error, { email }) => [
        { type: 'Admin', id: 'admin-accounts' },
        { type: 'Admin', id: `account:${email}` },
        { type: 'Admin', id: `employee-access:${email}` },
      ],
    }),
    deleteAdminAccount: build.mutation<AuthResponse, string>({
      query: (email) => ({
        url: `/auth/admin/accounts/${encodeURIComponent(email)}`,
        method: 'DELETE',
        timeout: 60_000,
      }),
      invalidatesTags: (_result, _error, email) => [
        { type: 'Admin', id: 'admin-accounts' },
        { type: 'Admin', id: `account:${email}` },
      ],
    }),
    resetAdminAccountPassword: build.mutation<AdminAccount, ResetAdminPasswordRequest>({
      query: ({ email, password }) => ({
        url: `/auth/admin/accounts/${encodeURIComponent(email)}/password`,
        method: 'PATCH',
        timeout: 60_000,
        body: { password },
      }),
      invalidatesTags: (_result, _error, { email }) => [
        { type: 'Admin', id: 'admin-accounts' },
        { type: 'Admin', id: `account:${email}` },
      ],
    }),
    updateAdminWhitelist: build.mutation<AdminAccount, { email: string; enabled: boolean }>({
      query: ({ email, enabled }) => ({
        url: '/auth/admin/whitelist',
        method: 'PUT',
        timeout: 60_000,
        body: { email, enabled },
      }),
      invalidatesTags: (_result, _error, { email }) => [
        { type: 'Admin', id: 'admin-accounts' },
        { type: 'Admin', id: `account:${email}` },
      ],
    }),
  }),
  overrideExisting: false,
});

export const {
  useGetAdminAccountsQuery,
  useLazyGetAdminAccountsQuery,
  useGetExportConversationsQuery,
  useLazyGetExportConversationsQuery,
  useGetUsageSessionDetailQuery,
  useLazyGetUsageSessionDetailQuery,
  useUpdateAdminAccountAttributesMutation,
  useGetAdminOrganizationTreeQuery,
  useCreateAdminAccountMutation,
  useRestoreAdminAccountMutation,
  useDeleteAdminAccountMutation,
  useResetAdminAccountPasswordMutation,
  useUpdateAdminWhitelistMutation,
  useGetAdminEmployeeAccessQuery,
  useLazyGetAdminEmployeeAccessQuery,
  useUpdateAdminEmployeeAccessMutation,
  useGetAdminPermissionCatalogQuery,
  useGetAdminPromptSourceQuery,
  useUpdateAdminPromptSourceMutation,
  useGetAdminDataMaterialSourceQuery,
  useUpdateAdminDataMaterialSourceMutation,
} = adminApi;
