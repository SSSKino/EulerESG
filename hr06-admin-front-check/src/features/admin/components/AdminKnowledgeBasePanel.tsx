import {
  ChevronRight,
  ExternalLink,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  LoaderCircle,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  UploadCloud,
  UserRound,
  UsersRound,
  X,
} from 'lucide-react';
import {
  type DragEvent,
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useNavigate } from 'react-router-dom';
import {
  type KnowledgeBase,
  type KnowledgeDocument,
  type KnowledgePermission,
  type KnowledgePermissionLevel,
  type KnowledgePermissionSubject,
  useGetConnectorStatusQuery,
  useGetDocumentPermissionsQuery,
  useGetBasePermissionsQuery,
  useGetKnowledgeBasesQuery,
  useGetKnowledgeBaseDocumentsQuery,
  useGetKnowledgeDocumentsQuery,
  useCreateKnowledgeBaseMutation,
  useDeleteKnowledgeBaseMutation,
  useDeleteKnowledgeDocumentMutation,
  useSyncKnowledgeDocumentMutation,
  useUploadKnowledgeDocumentMutation,
  useUpdateDocumentPermissionsMutation,
  useUpdateBasePermissionsMutation,
  knowledgeDocumentContentUrl,
  attributeMatchCount,
  attributeValues,
  documentDisplayStatus,
  filterKnowledgeDocuments,
  type KnowledgeDocumentDisplayStatus,
  type KnowledgeFileFilter,
} from '../../knowledge';
import {
  useGetAdminAccountsQuery,
  useUpdateAdminAccountAttributesMutation,
} from '../api';
import { useLanguage } from '../../../i18n/LanguageContext';
import type { AdminAccount } from '../types';
import { userFacingErrorMessage } from '../../../utils/displayText';
import { AdminSelect } from './AdminSelect';
import styles from './AdminKnowledgeBasePanel.module.css';

type LoadState = 'idle' | 'loading' | 'ready' | 'error';

type KnowledgeContextMenu = {
  baseId: string;
  left: number;
  top: number;
};

const PERMISSION_LEVELS: KnowledgePermissionLevel[] = ['read', 'write', 'manage'];
const ATTRIBUTE_PERMISSION_TYPES: KnowledgePermissionSubject[] = ['department', 'company', 'role'];
const DATE_TIME_FORMATTER = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
// The repository list is useful without loading every document.  Keep the
// root catalogue refresh deliberately low frequency, while an opened folder
// gets a fast scoped refresh so an in-progress upload remains responsive.
const DOCUMENT_POLL_INTERVAL_MS = 5_000;
const ROOT_DOCUMENT_POLL_INTERVAL_MS = 30_000;

function formatBytes(value: number | null | undefined, translate: (source: string, english?: string) => string): string {
  if (!value || value < 0) return translate('大小未知', 'Size unavailable');
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
  return `${(value / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function formatFileCount(value: number | null | undefined, translate: (source: string, english?: string) => string): string {
  const count = Math.max(0, value ?? 0);
  return translate(`${count} 个文件`, `${count} ${count === 1 ? 'file' : 'files'}`);
}

function formatDate(value: string | null | undefined, translate: (source: string, english?: string) => string): string {
  if (!value) return translate('暂无更新时间', 'No update time');
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const elapsedMs = Date.now() - date.getTime();
  if (elapsedMs >= 0 && elapsedMs < 7 * 24 * 60 * 60 * 1000) {
    const minutes = Math.floor(elapsedMs / 60_000);
    if (minutes < 1) return translate('刚刚', 'Just now');
    if (minutes < 60) return translate(`${minutes} 分钟前`, `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`);
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return translate(`${hours} 小时前`, `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`);
    const days = Math.floor(hours / 24);
    return translate(`${days} 天前`, `${days} ${days === 1 ? 'day' : 'days'} ago`);
  }
  return DATE_TIME_FORMATTER.format(date);
}

function documentOwner(document: KnowledgeDocument, translate: (source: string, english?: string) => string): string {
  const raw = document as KnowledgeDocument & Record<string, unknown>;
  const owner = raw.owner_name ?? raw.owner ?? raw.created_by ?? raw.uploaded_by;
  return typeof owner === 'string' && owner.trim()
    ? owner.trim()
    : translate('你', 'You');
}

function documentDisplayName(document: KnowledgeDocument): string {
  const candidate = String(document.filename || document.name || '').trim();
  const parts = candidate.split(/[\\/]/u).filter(Boolean);
  return parts[parts.length - 1] || candidate;
}

function documentMeta(document: KnowledgeDocument, translate: (source: string, english?: string) => string): string {
  const values = [
    document.scope || translate('通用 HR', 'General HR'),
    formatBytes(document.size_bytes, translate),
    document.chunk_count != null ? `${document.chunk_count} ${translate('段', 'chunks')}` : '',
  ].filter(Boolean);
  return values.join(' · ');
}

function fileStatusLabel(
  value: KnowledgeDocumentDisplayStatus,
  translate: (source: string, english?: string) => string,
): string {
  switch (value) {
    case 'ready': return translate('可检索', 'Ready');
    case 'processing': return translate('处理中', 'Processing');
    case 'failed': return translate('处理失败', 'Failed');
    case 'archived': return translate('已归档', 'Archived');
    case 'not_indexed': return translate('未建立索引', 'Not indexed');
    default: return translate('状态未知', 'Unknown');
  }
}

function fileStatusClass(value: KnowledgeDocumentDisplayStatus): string {
  if (value === 'ready') return 'is-ready';
  if (value === 'processing') return 'is-processing';
  if (value === 'failed') return 'is-failed';
  if (value === 'not_indexed') return 'is-not-indexed';
  if (value === 'archived') return 'is-archived';
  return 'is-unknown';
}

function normalizedPermission(value: KnowledgePermission): KnowledgePermission {
  return {
    ...value,
    email: String(value.email || '').trim().toLowerCase(),
    subject_type: value.subject_type || 'email',
    subject_id: String(value.subject_id || value.email || '').trim().toLowerCase(),
    level: PERMISSION_LEVELS.includes(value.level) ? value.level : 'read',
  };
}

function permissionSubjectLabel(value: KnowledgePermissionSubject | undefined, translate: (source: string, english?: string) => string): string {
  if (value === 'department') return translate('部门', 'Department');
  if (value === 'company') return translate('公司', 'Company');
  if (value === 'role') return translate('角色', 'Role');
  return translate('用户', 'User');
}

export function AdminKnowledgeBasePanel() {
  const { translate } = useLanguage();
  const navigate = useNavigate();
  // The folder grid is the first level of the browser. `null` means the
  // repository root, where files stay hidden until a folder is opened.
  const [openedBaseId, setOpenedBaseId] = useState<string | null>(null);
  const [permissionDocument, setPermissionDocument] = useState<KnowledgeDocument | null>(null);
  const [permissionBase, setPermissionBase] = useState<KnowledgeBase | null>(null);
  const {
    data: connectorStatus,
    isLoading: connectorLoading,
    isFetching: connectorFetching,
    isError: connectorHasError,
    refetch: refetchConnectorStatus,
  } = useGetConnectorStatusQuery();
  const {
    data: basesResult,
    isLoading: basesLoading,
    isFetching: basesFetching,
    error: baseQueryError,
    refetch: refetchKnowledgeBases,
  } = useGetKnowledgeBasesQuery();
  const {
    data: documentsResult,
    isLoading: documentsLoading,
    isFetching: documentsFetching,
    error: documentsQueryError,
    refetch: refetchKnowledgeDocuments,
  } = useGetKnowledgeDocumentsQuery();
  const {
    data: openedBaseDocumentsResult,
    refetch: refetchOpenedBaseDocuments,
  } = useGetKnowledgeBaseDocumentsQuery(openedBaseId || '', { skip: !openedBaseId });
  const {
    data: documentPermissionsResult,
    isLoading: documentPermissionsLoading,
    isFetching: documentPermissionsFetching,
    error: documentPermissionsQueryError,
  } = useGetDocumentPermissionsQuery(permissionDocument?.id || '', { skip: !permissionDocument });
  const {
    data: basePermissionsResult,
    isLoading: basePermissionsLoading,
    isFetching: basePermissionsFetching,
    error: basePermissionsQueryError,
  } = useGetBasePermissionsQuery(permissionBase?.id || '', { skip: !permissionBase });
  const {
    data: adminAccountsResult,
    isLoading: adminAccountsLoading,
    isFetching: adminAccountsFetching,
    error: adminAccountsQueryError,
  } = useGetAdminAccountsQuery(undefined, {
    skip: !permissionDocument && !permissionBase,
  });
  const [createKnowledgeBase] = useCreateKnowledgeBaseMutation();
  const [deleteKnowledgeBase] = useDeleteKnowledgeBaseMutation();
  const [deleteKnowledgeDocument] = useDeleteKnowledgeDocumentMutation();
  const [syncKnowledgeDocument] = useSyncKnowledgeDocumentMutation();
  const [uploadKnowledgeDocument] = useUploadKnowledgeDocumentMutation();
  const [updateDocumentPermissions] = useUpdateDocumentPermissionsMutation();
  const [updateBasePermissions] = useUpdateBasePermissionsMutation();
  const [updateAdminAccountAttributes] = useUpdateAdminAccountAttributesMutation();
  // Repository, document, and connector data are server state. Keep the
  // canonical values in RTK Query so mutations invalidate all mounted views;
  // local state below is reserved for drafts, dialogs, and transient UI.
  const bases = basesResult?.items || [];
  const documents = documentsResult?.items || [];
  const [baseActionError, setBaseActionError] = useState<unknown>(null);
  const [documentActionError, setDocumentActionError] = useState<unknown>(null);
  const baseState: LoadState = baseQueryError ? 'error' : basesLoading || basesFetching ? 'loading' : 'ready';
  const baseError = baseQueryError || baseActionError;
  const loadState: LoadState = documentsQueryError ? 'error' : documentsLoading || documentsFetching ? 'loading' : 'ready';
  const loadError = documentsQueryError || documentActionError;
  const connectorState: LoadState = connectorHasError ? 'error' : connectorLoading || connectorFetching ? 'loading' : 'ready';
  const [showCreateBase, setShowCreateBase] = useState(false);
  const [showUpload, setShowUpload] = useState(false);
  const [repositoryListOpen, setRepositoryListOpen] = useState(true);
  const [contextMenu, setContextMenu] = useState<KnowledgeContextMenu | null>(null);
  const [baseName, setBaseName] = useState('');
  const [baseDescription, setBaseDescription] = useState('');
  const [baseBusy, setBaseBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<KnowledgeFileFilter>('all');
  const [file, setFile] = useState<File | null>(null);
  // Repository identity and retrieval scope are different concepts. The
  // former is the stable WeKnora/local KB id; the latter is the business
  // domain used by workflow retrieval (for example employee or performance).
  const [knowledgeBaseId, setKnowledgeBaseId] = useState('');
  const [scope, setScope] = useState('general');
  const [description, setDescription] = useState('');
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadError, setUploadError] = useState<unknown>(null);
  const [uploadMessage, setUploadMessage] = useState('');
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [previewDocument, setPreviewDocument] = useState<KnowledgeDocument | null>(null);
  const [permissions, setPermissions] = useState<KnowledgePermission[]>([]);
  const [attributePermissions, setAttributePermissions] = useState<KnowledgePermission[]>([]);
  const [permissionSubjectType, setPermissionSubjectType] = useState<KnowledgePermissionSubject>('department');
  const [permissionSubjectId, setPermissionSubjectId] = useState('');
  const [permissionInheritsBase, setPermissionInheritsBase] = useState<boolean | null>(null);
  const [permissionState, setPermissionState] = useState<LoadState>('idle');
  const [permissionError, setPermissionError] = useState<unknown>(null);
  const [permissionBusy, setPermissionBusy] = useState(false);
  const [permissionSearch, setPermissionSearch] = useState('');
  const [permissionMessage, setPermissionMessage] = useState('');
  const [deleteBusy, setDeleteBusy] = useState<string | null>(null);
  const [syncBusy, setSyncBusy] = useState<string | null>(null);
  const [basePermissions, setBasePermissions] = useState<KnowledgePermission[]>([]);
  const [baseAttributePermissions, setBaseAttributePermissions] = useState<KnowledgePermission[]>([]);
  const [basePermissionSubjectType, setBasePermissionSubjectType] = useState<KnowledgePermissionSubject>('department');
  const [basePermissionSubjectId, setBasePermissionSubjectId] = useState('');
  const [basePermissionState, setBasePermissionState] = useState<LoadState>('idle');
  const [basePermissionError, setBasePermissionError] = useState<unknown>(null);
  const [basePermissionBusy, setBasePermissionBusy] = useState(false);
  const [basePermissionSearch, setBasePermissionSearch] = useState('');
  const [basePermissionMessage, setBasePermissionMessage] = useState('');
  const [baseDeleteBusy, setBaseDeleteBusy] = useState<string | null>(null);
  const [attributeAccount, setAttributeAccount] = useState<AdminAccount | null>(null);
  const [attributeDepartment, setAttributeDepartment] = useState('');
  const [attributeCompany, setAttributeCompany] = useState('');
  const [attributeBusy, setAttributeBusy] = useState(false);
  const [attributeError, setAttributeError] = useState<unknown>(null);
  const [attributeMessage, setAttributeMessage] = useState('');
  const permissionAccounts = useMemo(
    () => (adminAccountsResult?.items || []).filter((account) => account.is_active !== false),
    [adminAccountsResult?.items],
  );
  const basePermissionAccounts = permissionAccounts;
  const permissionAccountsLoading = adminAccountsLoading || adminAccountsFetching;

  useEffect(() => {
    if (!permissionDocument) return;
    if (documentPermissionsQueryError || adminAccountsQueryError) {
      setPermissionError(documentPermissionsQueryError || adminAccountsQueryError);
      setPermissionState('error');
      return;
    }
    if (documentPermissionsLoading || documentPermissionsFetching || permissionAccountsLoading) {
      setPermissionState('loading');
      return;
    }
    if (!documentPermissionsResult || permissionError) return;
    const loaded = documentPermissionsResult.items.map(normalizedPermission);
    setPermissionInheritsBase(documentPermissionsResult.inherits_base ?? null);
    setPermissions(loaded.filter((item) => ['email', 'user'].includes(item.subject_type || 'email')));
    setAttributePermissions(loaded.filter((item) => ATTRIBUTE_PERMISSION_TYPES.includes(item.subject_type as KnowledgePermissionSubject)));
    setPermissionState('ready');
  }, [adminAccountsQueryError, documentPermissionsFetching, documentPermissionsLoading, documentPermissionsQueryError, documentPermissionsResult, permissionAccountsLoading, permissionDocument, permissionError]);

  useEffect(() => {
    if (!permissionBase) return;
    if (basePermissionsQueryError || adminAccountsQueryError) {
      setBasePermissionError(basePermissionsQueryError || adminAccountsQueryError);
      setBasePermissionState('error');
      return;
    }
    if (basePermissionsLoading || basePermissionsFetching || permissionAccountsLoading) {
      setBasePermissionState('loading');
      return;
    }
    if (!basePermissionsResult || basePermissionError) return;
    const loaded = basePermissionsResult.items.map(normalizedPermission);
    setBasePermissions(loaded.filter((item) => ['email', 'user'].includes(item.subject_type || 'email')));
    setBaseAttributePermissions(loaded.filter((item) => ATTRIBUTE_PERMISSION_TYPES.includes(item.subject_type as KnowledgePermissionSubject)));
    setBasePermissionState('ready');
  }, [adminAccountsQueryError, basePermissionError, basePermissionsFetching, basePermissionsLoading, basePermissionsQueryError, basePermissionsResult, permissionAccountsLoading, permissionBase]);

  const openedBase = useMemo(
    () => (openedBaseId ? bases.find((base) => base.id === openedBaseId) || null : null),
    [bases, openedBaseId],
  );

  useEffect(() => {
    if (openedBaseId && !bases.some((base) => base.id === openedBaseId)) setOpenedBaseId(null);
  }, [bases, openedBaseId]);

  useEffect(() => {
    if (knowledgeBaseId && bases.some((base) => base.id === knowledgeBaseId)) return;
    setKnowledgeBaseId(bases[0]?.id || '');
  }, [bases, knowledgeBaseId]);

  const openContextMenu = useCallback((baseId: string, clientX: number, clientY: number) => {
    const menuWidth = 236;
    const menuHeight = 208;
    const edge = 8;
    setContextMenu({
      baseId,
      left: Math.max(edge, Math.min(clientX, window.innerWidth - menuWidth - edge)),
      top: Math.max(edge, Math.min(clientY, window.innerHeight - menuHeight - edge)),
    });
  }, []);

  // Folder actions are available from the native-style context menu so the
  // grid stays visually quiet. Close it when focus moves elsewhere or Escape
  // is pressed, and keep it inside the viewport after a resize or scroll.
  useEffect(() => {
    if (!contextMenu) return undefined;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest('[data-knowledge-context-menu]')) setContextMenu(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setContextMenu(null);
    };
    const closeOnViewportChange = () => setContextMenu(null);
    document.addEventListener('pointerdown', closeOnOutsidePointer);
    document.addEventListener('keydown', closeOnEscape);
    window.addEventListener('resize', closeOnViewportChange);
    window.addEventListener('scroll', closeOnViewportChange, true);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer);
      document.removeEventListener('keydown', closeOnEscape);
      window.removeEventListener('resize', closeOnViewportChange);
      window.removeEventListener('scroll', closeOnViewportChange, true);
    };
  }, [contextMenu]);
  const permissionLevelOptions = useMemo(() => [
    { value: 'read', label: translate('只读检索', 'Read') },
    { value: 'write', label: translate('写入授权', 'Write access') },
    { value: 'manage', label: translate('管理授权', 'Manage access') },
  ] as const, [translate]);
  const attributeTypeOptions = useMemo(() => ATTRIBUTE_PERMISSION_TYPES.map((type) => ({
    value: type,
    label: permissionSubjectLabel(type, translate),
  })), [translate]);
  const attributeLevelOptions = useMemo(() => [
    { value: 'read', label: translate('只读', 'Read') },
    { value: 'write', label: translate('写入', 'Write') },
    { value: 'manage', label: translate('管理', 'Manage') },
  ] as const, [translate]);
  const knowledgeBaseOptions = useMemo(() => [
    { value: '', label: translate('自动创建/使用默认仓库', 'Create or use the default repository') },
    ...bases.map((base) => ({ value: base.id, label: base.name })),
  ], [bases, translate]);

  const loadBases = useCallback(async () => {
    await refetchKnowledgeBases();
  }, [refetchKnowledgeBases]);

  const loadDocuments = useCallback(async () => {
    await refetchKnowledgeDocuments();
  }, [refetchKnowledgeDocuments]);

  const loadConnectorStatus = useCallback(async () => {
    await refetchConnectorStatus();
  }, [refetchConnectorStatus]);

  const documentsForStatusPolling = openedBaseId
    ? (openedBaseDocumentsResult?.items || [])
    : documents;
  const hasProcessingDocuments = useMemo(
    () => documentsForStatusPolling.some((document) => document.status === 'processing' || document.retrieval_index_status === 'processing'),
    [documentsForStatusPolling],
  );

  useEffect(() => {
    if (!hasProcessingDocuments) return undefined;
    const refresh = openedBaseId ? refetchOpenedBaseDocuments : loadDocuments;
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    const interval = openedBaseId ? DOCUMENT_POLL_INTERVAL_MS : ROOT_DOCUMENT_POLL_INTERVAL_MS;
    const timer = window.setInterval(refreshWhenVisible, interval);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [hasProcessingDocuments, loadDocuments, openedBaseId, refetchOpenedBaseDocuments]);

  // Keep the aggregate result as a temporary fallback while a scoped query
  // is loading. This avoids a blank table when a user opens a folder and the
  // server response is still in flight.
  const aggregateDocumentsInView = useMemo(
    () => openedBaseId === null
      ? []
      : documents.filter((document) => document.knowledge_base_id === openedBaseId),
    [documents, openedBaseId],
  );
  const documentsInView = useMemo(
    () => openedBaseId === null
      ? []
      : openedBaseDocumentsResult?.items || aggregateDocumentsInView,
    [aggregateDocumentsInView, openedBaseDocumentsResult?.items, openedBaseId],
  );

  const visibleDocuments = useMemo(() => {
    return filterKnowledgeDocuments(documentsInView, {
      query,
      status: statusFilter,
      sort: 'updated',
    });
  }, [documentsInView, query, statusFilter]);

  const statusFilterOptions = useMemo(() => [
    { value: 'all', label: translate('全部状态', 'All statuses') },
    { value: 'ready', label: translate('可检索', 'Ready') },
    { value: 'processing', label: translate('处理中', 'Processing') },
    { value: 'failed', label: translate('处理失败', 'Failed') },
    { value: 'not_indexed', label: translate('未建立索引', 'Not indexed') },
  ] as const, [translate]);

  const retrievalProvider = connectorStatus?.retrieval_provider || 'pgvector';
  const connectorConnected = connectorStatus?.provider === 'weknora' && connectorStatus.configured;

  const openPermissions = (document: KnowledgeDocument) => {
    setPermissionDocument(document);
    setPermissionState('loading');
    setPermissionError(null);
    setPermissionMessage('');
    setPermissionSearch('');
    setPermissions([]);
    setAttributePermissions([]);
    setPermissionInheritsBase(null);
  };

  const closePermissions = () => {
    if (permissionBusy) return;
    setPermissionDocument(null);
    setPermissions([]);
    setAttributePermissions([]);
    setPermissionError(null);
    setPermissionMessage('');
    setPermissionInheritsBase(null);
  };

  const closePreview = () => setPreviewDocument(null);

  const openBasePermissions = (base: KnowledgeBase) => {
    setPermissionBase(base);
    setBasePermissionState('loading');
    setBasePermissionError(null);
    setBasePermissionMessage('');
    setBasePermissionSearch('');
    setBasePermissions([]);
    setBaseAttributePermissions([]);
  };

  const closeBasePermissions = () => {
    if (basePermissionBusy) return;
    setPermissionBase(null);
    setBasePermissions([]);
    setBaseAttributePermissions([]);
    setBasePermissionError(null);
    setBasePermissionMessage('');
  };

  const permissionRows = useMemo(() => {
    const byEmail = new Map(permissions.map((item) => [item.email, item]));
    const normalized = permissionSearch.trim().toLocaleLowerCase();
    return permissionAccounts
      .filter((account) => !normalized || [account.email, account.display_name, account.department, account.company, account.role].some((value) => String(value || '').toLocaleLowerCase().includes(normalized)))
      .map((account) => ({
        account,
        permission: byEmail.get(account.email.toLowerCase()) || null,
      }));
  }, [permissionAccounts, permissionSearch, permissions]);

  const basePermissionRows = useMemo(() => {
    const byEmail = new Map(basePermissions.map((item) => [item.email, item]));
    const normalized = basePermissionSearch.trim().toLocaleLowerCase();
    return basePermissionAccounts
      .filter((account) => !normalized || [account.email, account.display_name, account.department, account.company, account.role].some((value) => String(value || '').toLocaleLowerCase().includes(normalized)))
      .map((account) => ({
        account,
        permission: byEmail.get(account.email.toLowerCase()) || null,
      }));
  }, [basePermissionAccounts, basePermissionSearch, basePermissions]);

  const openAttributeEditor = (account: AdminAccount) => {
    if (!account.registered) return;
    setAttributeAccount(account);
    setAttributeDepartment(account.department || '');
    setAttributeCompany(account.company || '');
    setAttributeError(null);
    setAttributeMessage('');
  };

  const closeAttributeEditor = () => {
    if (attributeBusy) return;
    setAttributeAccount(null);
    setAttributeError(null);
    setAttributeMessage('');
  };

  const saveAccountAttributes = async () => {
    if (!attributeAccount || attributeBusy) return;
    setAttributeBusy(true);
    setAttributeError(null);
    setAttributeMessage('');
    try {
      const updated = await updateAdminAccountAttributes({
        email: attributeAccount.email,
        attributes: {
          department: attributeDepartment,
          company: attributeCompany,
        },
      }).unwrap();
      setAttributeAccount(updated);
      setAttributeDepartment(updated.department || '');
      setAttributeCompany(updated.company || '');
      setAttributeMessage(translate('属性已保存；该用户需要重新登录后生效。', 'Attributes saved; the user must sign in again for them to take effect.'));
    } catch (error) {
      setAttributeError(error);
    } finally {
      setAttributeBusy(false);
    }
  };

  const togglePermission = (email: string) => {
    const normalizedEmail = email.trim().toLowerCase();
    setPermissions((current) => current.some((item) => item.email === normalizedEmail)
      ? current.filter((item) => item.email !== normalizedEmail)
      : [...current, { email: normalizedEmail, level: 'read' }]);
    setPermissionMessage('');
  };

  const addAttributePermission = () => {
    const subjectId = permissionSubjectId.trim().toLowerCase();
    if (!subjectId) return;
    setAttributePermissions((current) => current.some((item) => item.subject_type === permissionSubjectType && item.subject_id === subjectId)
      ? current
      : [...current, { email: subjectId, subject_type: permissionSubjectType, subject_id: subjectId, level: 'read' }]);
    setPermissionSubjectId('');
    setPermissionMessage('');
  };

  const removeAttributePermission = (subjectType: KnowledgePermissionSubject, subjectId: string) => {
    setAttributePermissions((current) => current.filter((item) => !(item.subject_type === subjectType && item.subject_id === subjectId)));
  };

  const addBaseAttributePermission = () => {
    const subjectId = basePermissionSubjectId.trim().toLowerCase();
    if (!subjectId) return;
    setBaseAttributePermissions((current) => current.some((item) => item.subject_type === basePermissionSubjectType && item.subject_id === subjectId)
      ? current
      : [...current, { email: subjectId, subject_type: basePermissionSubjectType, subject_id: subjectId, level: 'read' }]);
    setBasePermissionSubjectId('');
    setBasePermissionMessage('');
  };

  const removeBaseAttributePermission = (subjectType: KnowledgePermissionSubject, subjectId: string) => {
    setBaseAttributePermissions((current) => current.filter((item) => !(item.subject_type === subjectType && item.subject_id === subjectId)));
  };

  const changePermissionLevel = (email: string, level: KnowledgePermissionLevel) => {
    setPermissions((current) => current.map((item) => item.email === email ? { ...item, level } : item));
    setPermissionMessage('');
  };

  const toggleBasePermission = (email: string) => {
    const normalizedEmail = email.trim().toLowerCase();
    setBasePermissions((current) => current.some((item) => item.email === normalizedEmail)
      ? current.filter((item) => item.email !== normalizedEmail)
      : [...current, { email: normalizedEmail, level: 'read' }]);
    setBasePermissionMessage('');
  };

  const changeBasePermissionLevel = (email: string, level: KnowledgePermissionLevel) => {
    setBasePermissions((current) => current.map((item) => item.email === email ? { ...item, level } : item));
    setBasePermissionMessage('');
  };

  const savePermissions = async () => {
    if (!permissionDocument || permissionBusy) return;
    setPermissionBusy(true);
    setPermissionError(null);
    setPermissionMessage('');
    try {
      const result = await updateDocumentPermissions({
        documentId: permissionDocument.id,
        baseId: permissionDocument.knowledge_base_id || undefined,
        permissions: [...permissions, ...attributePermissions],
      }).unwrap();
      const loaded = result.items.map(normalizedPermission);
      setPermissionInheritsBase(result.inherits_base ?? null);
      setPermissions(loaded.filter((item) => ['email', 'user'].includes(item.subject_type || 'email')));
      setAttributePermissions(loaded.filter((item) => ATTRIBUTE_PERMISSION_TYPES.includes(item.subject_type as KnowledgePermissionSubject)));
      setPermissionMessage(translate('权限已保存。', 'Permissions saved.'));
    } catch (error) {
      setPermissionError(error);
    } finally {
      setPermissionBusy(false);
    }
  };

  const saveBasePermissions = async () => {
    if (!permissionBase || basePermissionBusy) return;
    setBasePermissionBusy(true);
    setBasePermissionError(null);
    setBasePermissionMessage('');
    try {
      const result = await updateBasePermissions({
        baseId: permissionBase.id,
        permissions: [...basePermissions, ...baseAttributePermissions],
      }).unwrap();
      const loaded = result.items.map(normalizedPermission);
      setBasePermissions(loaded.filter((item) => ['email', 'user'].includes(item.subject_type || 'email')));
      setBaseAttributePermissions(loaded.filter((item) => ATTRIBUTE_PERMISSION_TYPES.includes(item.subject_type as KnowledgePermissionSubject)));
      setBasePermissionMessage(translate('知识仓库权限已保存。', 'Repository permissions saved.'));
    } catch (error) {
      setBasePermissionError(error);
    } finally {
      setBasePermissionBusy(false);
    }
  };

  const chooseFile = (nextFile: File | null) => {
    setFile(nextFile);
    setUploadError(null);
    setUploadMessage('');
    if (!nextFile) return;
    if (nextFile.size <= 0) {
      setFile(null);
      setUploadError(translate('不能上传空文件。', 'Empty files cannot be uploaded.'));
      return;
    }
    const maxUploadBytes = connectorStatus?.max_upload_bytes || 0;
    if (maxUploadBytes > 0 && nextFile.size > maxUploadBytes) {
      setFile(null);
      setUploadError(translate(`文件超过 ${formatBytes(maxUploadBytes, translate)} 的上传上限。`, `The file exceeds the ${formatBytes(maxUploadBytes, translate)} upload limit.`));
    }
  };

  const onFileDrop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setIsDraggingFile(false);
    chooseFile(event.dataTransfer.files?.[0] || null);
  };

  const uploadDocument = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!file || uploadBusy) return;
    if (file.size <= 0) {
      setUploadError(translate('不能上传空文件。', 'Empty files cannot be uploaded.'));
      return;
    }
    const maxUploadBytes = connectorStatus?.max_upload_bytes || 0;
    if (maxUploadBytes > 0 && file.size > maxUploadBytes) {
      setUploadError(translate(`文件超过 ${formatBytes(maxUploadBytes, translate)} 的上传上限。`, `The file exceeds the ${formatBytes(maxUploadBytes, translate)} upload limit.`));
      return;
    }
    setUploadBusy(true);
    setUploadError(null);
    setUploadMessage('');
    try {
      const document = await uploadKnowledgeDocument({
        file,
        options: {
          knowledgeBaseId: knowledgeBaseId || undefined,
          scope,
          description,
        },
      }).unwrap();
      setFile(null);
      if (document.knowledge_base_id) setKnowledgeBaseId(document.knowledge_base_id);
      setDescription('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      setUploadMessage(connectorConnected && retrievalProvider === 'weknora'
        ? translate('文件已上传，WeKnora 正在建立工作流索引。', 'File uploaded; WeKnora is building the workflow index.')
        : document.retrieval_index_status === 'processing'
          ? translate('文件已保存，已排队同步到当前工作流索引。', 'File saved and queued for the active workflow index.')
          : document.retrieval_index_status === 'failed'
            ? translate('文件已保存，但工作流同步失败，可在文件列表中重试。', 'File saved, but workflow sync failed. Retry it from the file list.')
            : translate('文件已保存到知识仓库。', 'File saved to the knowledge repository.'));
    } catch (error) {
      setUploadError(error);
    } finally {
      setUploadBusy(false);
    }
  };

  const createBase = async () => {
    const name = baseName.trim();
    if (!name || baseBusy) return;
    setBaseBusy(true);
    setBaseActionError(null);
    try {
      const base = await createKnowledgeBase({ name, description: baseDescription }).unwrap();
      setKnowledgeBaseId(base.id);
      setBaseName('');
      setBaseDescription('');
      setShowCreateBase(false);
    } catch (error) {
      setBaseActionError(error);
    } finally {
      setBaseBusy(false);
    }
  };

  const deleteBase = async (base: KnowledgeBase) => {
    if (baseDeleteBusy || !window.confirm(translate(
      `确定删除知识仓库“${base.name}”吗？其中的文件、远程索引和权限也会被移除。`,
      `Delete repository “${base.name}”? Its files, remote index, and permissions will also be removed.`,
    ))) return;
    setBaseDeleteBusy(base.id);
    setBaseActionError(null);
    try {
      await deleteKnowledgeBase(base.id).unwrap();
      setKnowledgeBaseId((current) => current === base.id ? '' : current);
      setOpenedBaseId((current) => current === base.id ? null : current);
      if (permissionBase?.id === base.id) closeBasePermissions();
    } catch (error) {
      setBaseActionError(error);
    } finally {
      setBaseDeleteBusy(null);
    }
  };

  const deleteDocument = async (document: KnowledgeDocument) => {
    if (deleteBusy || !window.confirm(translate(
      `确定删除“${document.name}”吗？相关索引和权限也会被移除。`,
      `Delete “${document.name}”? Its index and permissions will also be removed.`,
    ))) return;
    setDeleteBusy(document.id);
    setDocumentActionError(null);
    try {
      await deleteKnowledgeDocument({ documentId: document.id, baseId: document.knowledge_base_id || undefined }).unwrap();
      if (permissionDocument?.id === document.id) closePermissions();
    } catch (error) {
      setDocumentActionError(error);
    } finally {
      setDeleteBusy(null);
    }
  };

  const syncDocument = async (document: KnowledgeDocument) => {
    if (syncBusy) return;
    setSyncBusy(document.id);
    setDocumentActionError(null);
    try {
      await syncKnowledgeDocument({ documentId: document.id, baseId: document.knowledge_base_id || undefined }).unwrap();
    } catch (error) {
      setDocumentActionError(error);
    } finally {
      setSyncBusy(null);
    }
  };

  const displayError = (error: unknown, fallback: string): string => {
    const message = userFacingErrorMessage(error, undefined, fallback);
    return typeof message === 'string' ? message : fallback;
  };

  return (
    <section className={`admin-knowledge-workspace admin-knowledge-drive ${styles.scope}${openedBase ? ' has-opened-base' : ''}`} id="admin-panel-knowledge" role="tabpanel" aria-labelledby="admin-tab-knowledge">
      <header className="admin-knowledge-drive-header">
        <div className="admin-knowledge-drive-heading">
          <h2>{translate('知识仓库', 'Knowledge repositories')}</h2>
          <span className={`admin-knowledge-drive-status ${connectorConnected && retrievalProvider === 'weknora' ? 'is-connected' : ''} ${connectorState === 'error' ? 'is-error' : ''} ${connectorState === 'loading' ? 'is-loading' : ''}`} role="status" aria-live="polite">
            <span className="admin-knowledge-connector-indicator" aria-hidden="true"><i /></span>
            <strong>{connectorState === 'loading'
              ? translate('正在读取知识连接状态', 'Reading knowledge connection status')
              : connectorState === 'error'
                ? translate('检索服务状态暂不可用', 'Search service status unavailable')
                : connectorConnected && retrievalProvider === 'weknora'
                  ? translate('检索服务已连接', 'Search service connected')
                  : translate('文件管理已就绪', 'File management is ready')}</strong>
          </span>
        </div>
        <div className="admin-knowledge-drive-actions">
          <button className="admin-knowledge-drive-new" type="button" aria-expanded={showCreateBase} aria-controls="knowledge-create-folder" onClick={() => setShowCreateBase((current) => !current)}>
            <FolderPlus size={19} aria-hidden="true" />{translate('新建文件夹', 'New folder')}
          </button>
          <button className="admin-knowledge-drive-upload" type="button" aria-expanded={showUpload} aria-controls="knowledge-upload-file" onClick={() => setShowUpload((current) => !current)}>
            <UploadCloud size={19} aria-hidden="true" />{translate('上传文件', 'Upload file')}
          </button>
          <button className="icon-button" type="button" onClick={() => { void loadDocuments(); void loadBases(); void loadConnectorStatus(); }} disabled={loadState === 'loading' || baseState === 'loading' || connectorState === 'loading'} title={translate('刷新', 'Refresh')} aria-label={translate('刷新知识仓库', 'Refresh repositories')}>
            <RefreshCw size={19} aria-hidden="true" />
          </button>
        </div>
      </header>
      {Boolean(baseError) && <div className="auth-error admin-knowledge-drive-error" role="alert">{String(displayError(baseError, translate('知识仓库操作失败。', 'Knowledge repository operation failed.')))}</div>}
      {showCreateBase && <form id="knowledge-create-folder" className="admin-knowledge-create-form" onSubmit={(event) => { event.preventDefault(); void createBase(); }}>
        <label><span>{translate('文件夹名称', 'Folder name')}</span><input autoFocus required value={baseName} onChange={(event) => setBaseName(event.target.value)} placeholder={translate('例如：绩效管理', 'e.g. Performance management')} /></label>
        <label><span>{translate('说明（可选）', 'Description (optional)')}</span><input value={baseDescription} onChange={(event) => setBaseDescription(event.target.value)} /></label>
        <div className="admin-knowledge-drive-actions"><button className="btn btn-secondary" type="button" onClick={() => setShowCreateBase(false)} disabled={baseBusy}>{translate('取消', 'Cancel')}</button><button className="btn btn-primary" type="submit" disabled={baseBusy || !baseName.trim()}>{baseBusy && <LoaderCircle className="admin-loading-icon" size={17} />}{translate('创建', 'Create')}</button></div>
      </form>}

      {showUpload && <form id="knowledge-upload-file" className="admin-knowledge-upload-panel" onSubmit={uploadDocument}>
        <header className="admin-panel-heading">
          <div>
            <h2>{translate('上传知识文件', 'Upload knowledge file')}</h2>
            <p>{connectorConnected && retrievalProvider === 'weknora'
              ? translate('上传后自动建立索引，可在文件列表分配权限。', 'Files are indexed automatically; manage access in the file list.')
              : translate('上传后自动转换并建立索引，失败可在列表重试。', 'Files are converted and indexed automatically; retry failed items in the list.')}</p>
          </div>
          <button className="icon-button" type="button" onClick={() => setShowUpload(false)} aria-label={translate('收起上传面板', 'Close upload panel')}><X size={18} /></button>
        </header>
        <label
          className={`admin-knowledge-file-picker ${isDraggingFile ? 'is-dragging' : ''} ${file ? 'has-file' : ''}`}
          onDragEnter={(event) => { event.preventDefault(); setIsDraggingFile(true); }}
          onDragOver={(event) => { event.preventDefault(); setIsDraggingFile(true); }}
          onDragLeave={(event) => { if (event.currentTarget === event.target) setIsDraggingFile(false); }}
          onDrop={onFileDrop}
        >
          <UploadCloud size={24} aria-hidden="true" />
          <span><strong>{file?.name || translate('拖拽文件到这里，或点击选择', 'Drop a file here or click to choose')}</strong><small>{file ? `${formatBytes(file.size, translate)} · ${translate('准备上传', 'Ready to upload')}` : translate('支持 PDF、DOCX、XLSX、PPTX、Markdown 和 TXT。', 'PDF, DOCX, XLSX, PPTX, Markdown, and TXT are supported.')}</small></span>
          <input ref={fileInputRef} type="file" accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.md,.markdown,.txt" onChange={(event) => chooseFile(event.target.files?.[0] || null)} />
        </label>
        <div className="admin-knowledge-upload-fields">
          <label><span>{translate('知识仓库', 'Knowledge repository')}</span><AdminSelect value={knowledgeBaseId} onChange={setKnowledgeBaseId} aria-label={translate('知识仓库', 'Knowledge repository')} options={knowledgeBaseOptions} /></label>
          <label><span>{translate('业务作用域', 'Business scope')}</span><input value={scope} onChange={(event) => setScope(event.target.value)} placeholder={translate('例如：employee、performance', 'e.g. employee, performance')} /></label>
          <label><span>{translate('备注（可选）', 'Description (optional)')}</span><input value={description} onChange={(event) => setDescription(event.target.value)} placeholder={translate('例如：2026 绩效管理手册', 'e.g. 2026 performance handbook')} /></label>
        </div>
        {Boolean(uploadError) && <div className="auth-error" role="alert">{String(displayError(uploadError, translate('知识文件上传失败。', 'Knowledge file upload failed.')))}</div>}
        {uploadMessage && <div className="auth-success" role="status">{uploadMessage}</div>}
        <div className="admin-knowledge-actions"><button className="btn btn-primary" type="submit" disabled={!file || uploadBusy}>{uploadBusy ? <LoaderCircle className="admin-loading-icon" size={18} aria-hidden="true" /> : <UploadCloud size={18} aria-hidden="true" />}{uploadBusy ? translate('正在上传', 'Uploading') : connectorConnected && retrievalProvider === 'weknora' ? translate('上传并建立索引', 'Upload and index') : translate('上传到管理仓库', 'Upload to management store')}</button></div>
      </form>}
        {Boolean(bases.length) && <details
          className="admin-knowledge-base-list"
          open={repositoryListOpen}
          onToggle={(event) => setRepositoryListOpen(event.currentTarget.open)}
        >
          <summary className="admin-knowledge-base-list-heading">
            <span className="admin-knowledge-section-title"><Folder size={16} aria-hidden="true" /><strong>{translate('文件夹', 'Folders')}</strong><b>{bases.length}</b></span>
            <small>{translate('点击文件夹查看文件。', 'Open a folder to browse files.')}</small>
          </summary>
          <div className="admin-knowledge-folder-grid" data-knowledge-folder-grid role="list" aria-label={translate('知识仓库文件夹', 'Knowledge repository folders')}>
            {bases.map((base) => <div
              className={`admin-knowledge-base-row ${base.id === knowledgeBaseId ? 'is-selected' : ''} ${base.id === openedBaseId ? 'is-open' : ''}`}
              key={base.id}
              role="listitem"
              onContextMenu={(event) => { event.preventDefault(); openContextMenu(base.id, event.clientX, event.clientY); }}
            >
              <button
                className="admin-knowledge-base-open"
                type="button"
                onClick={() => { setOpenedBaseId(base.id); setKnowledgeBaseId(base.id); setQuery(''); setStatusFilter('all'); setContextMenu(null); }}
                onKeyDown={(event) => {
                  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                    event.preventDefault();
                    const rect = event.currentTarget.getBoundingClientRect();
                    openContextMenu(base.id, rect.left + 20, rect.bottom + 6);
                  }
                }}
                aria-haspopup="menu"
                aria-pressed={base.id === openedBaseId}
                title={translate(`打开${base.name}`, `Open ${base.name}`)}
              >
                <span className="admin-knowledge-base-name"><span className="admin-knowledge-base-icon">{base.id === openedBaseId ? <FolderOpen size={18} aria-hidden="true" /> : <Folder size={18} aria-hidden="true" />}</span><span><strong title={base.name}>{base.name}</strong><small>{formatFileCount(base.document_count, translate)}</small></span></span>
              </button>
            </div>)}
          </div>
        </details>}
      {contextMenu && (() => {
        const base = bases.find((item) => item.id === contextMenu.baseId);
        if (!base) return null;
        return <div
          className="admin-knowledge-context-menu"
          data-knowledge-context-menu
          role="menu"
          aria-label={translate(`${base.name} 的操作`, `Actions for ${base.name}`)}
          style={{ left: contextMenu.left, top: contextMenu.top }}
          onContextMenu={(event) => event.preventDefault()}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <div className="admin-knowledge-context-menu-heading">{base.name}</div>
          <button autoFocus className="admin-knowledge-base-menu-item" type="button" role="menuitem" onClick={() => { setContextMenu(null); navigate(`/admin/knowledge/${encodeURIComponent(base.id)}`); }}>
            <FolderOpen size={16} aria-hidden="true" /><span>{translate('打开详情页', 'Open details')}</span>
          </button>
          <button className="admin-knowledge-base-menu-item" type="button" role="menuitem" onClick={() => { setKnowledgeBaseId(base.id); setContextMenu(null); }}>
            <span>{base.id === knowledgeBaseId ? translate('当前仓库', 'Selected') : translate('选择仓库', 'Select repository')}</span>
          </button>
          <button className="admin-knowledge-base-menu-item" type="button" role="menuitem" onClick={() => { setContextMenu(null); void openBasePermissions(base); }}>
            <ShieldCheck size={16} aria-hidden="true" /><span>{translate('仓库权限', 'Repository access')}</span><small>{base.permission_count ?? 0}</small>
          </button>
          <button className="admin-knowledge-base-menu-item is-danger" type="button" role="menuitem" onClick={() => { setContextMenu(null); void deleteBase(base); }} disabled={baseDeleteBusy === base.id}>
            {baseDeleteBusy === base.id ? <LoaderCircle className="admin-loading-icon" size={16} aria-hidden="true" /> : <Trash2 size={16} aria-hidden="true" />}<span>{translate('删除仓库', 'Delete repository')}</span>
          </button>
        </div>;
      })()}
      {baseState === 'loading' && !bases.length && <div className="admin-empty" role="status"><LoaderCircle className="admin-loading-icon" size={20} />{translate('正在读取文件夹…', 'Loading folders…')}</div>}
      {baseState === 'ready' && !bases.length && <div className="admin-empty"><Folder size={28} aria-hidden="true" />{translate('还没有文件夹，点击“新建文件夹”开始。', 'No folders yet. Select New folder to get started.')}</div>}

      {openedBase && <section className="admin-knowledge-library">
        <div className="admin-knowledge-browser-header">
          <nav className="admin-knowledge-browser-path" aria-label={translate('知识库路径', 'Knowledge path')}>
            <button type="button" onClick={() => { setOpenedBaseId(null); setQuery(''); }} disabled={openedBaseId === null}>
              <Folder size={15} aria-hidden="true" />{translate('知识仓库', 'Knowledge repositories')}
            </button>
            {openedBase && <><ChevronRight size={15} aria-hidden="true" /><strong>{openedBase.name}</strong></>}
          </nav>
          <div className="admin-knowledge-toolbar"><label className="admin-knowledge-search"><Search size={17} aria-hidden="true" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={translate('搜索文件名或业务范围', 'Search by filename or business scope')} aria-label={translate('搜索知识文件', 'Search knowledge files')} />{query && <button className="admin-knowledge-search-clear" type="button" onClick={() => setQuery('')} aria-label={translate('清除搜索', 'Clear search')} title={translate('清除搜索', 'Clear search')}><X size={15} /></button>}</label><AdminSelect value={statusFilter} onChange={(value) => setStatusFilter(value as KnowledgeFileFilter)} aria-label={translate('文件状态', 'File status')} options={statusFilterOptions} /><div className="admin-knowledge-toolbar-actions"><span>{formatFileCount(visibleDocuments.length, translate)}</span><button className="icon-button" type="button" onClick={() => { void loadDocuments(); void loadBases(); void loadConnectorStatus(); }} disabled={loadState === 'loading' || baseState === 'loading' || connectorState === 'loading'} title={translate('刷新', 'Refresh')} aria-label={translate('刷新知识文件', 'Refresh knowledge files')}>{loadState === 'loading' || baseState === 'loading' || connectorState === 'loading' ? <LoaderCircle className="admin-loading-icon" size={18} /> : <RefreshCw size={18} />}</button></div></div>
        </div>
        {loadState === 'error' && <div className="auth-error" role="alert">{String(displayError(loadError, translate('无法读取知识文件。请确认 WeKnora 管理接口已配置。', 'Knowledge files could not be loaded. Confirm the WeKnora admin API is configured.')))}</div>}
        {loadState === 'loading' && !documents.length && <div className="admin-empty"><LoaderCircle className="admin-loading-icon" size={20} />{translate('正在读取知识库…', 'Loading knowledge base…')}</div>}
        {loadState !== 'loading' && !visibleDocuments.length && <div className="admin-empty"><FileText size={22} aria-hidden="true" />{query ? translate('没有匹配的文件。', 'No matching files.') : openedBase ? translate('这个文件夹还没有文件。可以从上方上传到当前仓库。', 'This folder has no files yet. Upload a file above to add one.') : translate('暂无知识文件，请先上传一个文件。', 'No knowledge files yet. Upload a file to begin.')}</div>}
        {Boolean(visibleDocuments.length) && <div className="admin-knowledge-table" role="table" aria-label={translate('知识文件列表', 'Knowledge file list')}>
          <div className="admin-knowledge-table-head" role="row"><span>{translate('名称', 'Name')}</span><span>{translate('所有者', 'Owner')}</span><span>{translate('修改时间', 'Modified')}</span><span>{translate('状态', 'Status')}</span><span>{translate('操作', 'Actions')}</span></div>
          {visibleDocuments.map((document) => <div className="admin-knowledge-table-row" role="row" key={document.id}>
            <div className="admin-knowledge-document-name admin-knowledge-document-open" role="button" tabIndex={0} onClick={() => setPreviewDocument(document)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setPreviewDocument(document); } }} title={translate('点击查看文件', 'Click to view file')} aria-label={translate(`查看 ${document.name}`, `View ${document.name}`)}><FileText size={19} aria-hidden="true" /><span><strong title={document.name}>{documentDisplayName(document)}</strong><small>{documentMeta(document, translate)}</small></span></div>
            <span className="admin-knowledge-owner">{documentOwner(document, translate)}</span>
            <span className="admin-knowledge-updated">{formatDate(document.updated_at || document.created_at, translate)}</span>
            <span className="admin-knowledge-status-stack">
              <span className={`admin-knowledge-status ${fileStatusClass(documentDisplayStatus(document))}`} title={document.retrieval_sync_error || undefined}><i aria-hidden="true" />{fileStatusLabel(documentDisplayStatus(document), translate)}</span>
              {document.retrieval_sync_attempt ? <small className="admin-knowledge-status-note">{translate(`第 ${document.retrieval_sync_attempt} 次同步`, `Sync attempt ${document.retrieval_sync_attempt}`)}</small> : null}
            </span>
<div className="admin-knowledge-row-actions"><button className="admin-knowledge-permissions-button" type="button" onClick={() => void openPermissions(document)} title={translate('文件权限', 'File permissions')} aria-label={translate(`${document.name} 的文件权限`, `File permissions for ${document.name}`)}><ShieldCheck size={16} aria-hidden="true" /><span className="sr-only">{translate('权限', 'Permissions')}</span>{(document.permission_count ?? 0) > 0 && <span>{document.permission_count}</span>}</button>{document.managed !== false && document.retrieval_index_status !== 'ready' && <button className="icon-button" type="button" onClick={() => void syncDocument(document)} disabled={syncBusy === document.id} title={translate(document.retrieval_index_status === 'failed' ? '重试同步' : '同步到工作流索引', document.retrieval_index_status === 'failed' ? 'Retry sync' : 'Sync to workflow index')} aria-label={translate('同步到当前工作流索引', 'Sync to active workflow index')}>{syncBusy === document.id ? <LoaderCircle className="admin-loading-icon" size={17} /> : <RefreshCw size={17} />}</button>}{document.managed !== false && <button className="icon-button admin-knowledge-delete" type="button" onClick={() => void deleteDocument(document)} disabled={deleteBusy === document.id} title={translate('删除文件', 'Delete file')} aria-label={translate(`删除 ${document.name}`, `Delete ${document.name}`)}>{deleteBusy === document.id ? <LoaderCircle className="admin-loading-icon" size={17} /> : <Trash2 size={17} />}</button>}</div>
          </div>)}
        </div>}
      </section>}

      {previewDocument && <div className="modal-backdrop admin-knowledge-preview-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) closePreview(); }}>
        <section className="admin-knowledge-preview-dialog" role="dialog" aria-modal="true" aria-labelledby="admin-knowledge-preview-title">
          <header className="admin-knowledge-preview-header">
            <div className="admin-knowledge-preview-heading"><FileText size={18} aria-hidden="true" /><div><h2 id="admin-knowledge-preview-title">{documentDisplayName(previewDocument)}</h2><p>{documentMeta(previewDocument, translate)}</p></div></div>
            <div className="admin-knowledge-preview-actions">
              <a className="icon-button" href={knowledgeDocumentContentUrl(previewDocument.id)} target="_blank" rel="noreferrer" title={translate('在新窗口打开', 'Open in new window')} aria-label={translate('在新窗口打开文件', 'Open file in a new window')}><ExternalLink size={17} aria-hidden="true" /></a>
              <button className="icon-button" type="button" onClick={closePreview} title={translate('关闭', 'Close')} aria-label={translate('关闭文件预览', 'Close file preview')}><X size={18} /></button>
            </div>
          </header>
          <div className="admin-knowledge-preview-frame-wrap"><iframe className="admin-knowledge-preview-frame" title={translate(`预览 ${documentDisplayName(previewDocument)}`, `Preview ${documentDisplayName(previewDocument)}`)} src={knowledgeDocumentContentUrl(previewDocument.id)} /></div>
        </section>
      </div>}

      {permissionDocument && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) closePermissions(); }}>
        <section className="admin-knowledge-permission-dialog" role="dialog" aria-modal="true" aria-labelledby="admin-knowledge-permission-title">
          <div className="modal-title-row"><div><h2 id="admin-knowledge-permission-title">{translate('文件权限', 'File permissions')}</h2><p>{permissionDocument.name}</p></div><button className="icon-button" type="button" onClick={closePermissions} disabled={permissionBusy} title={translate('关闭', 'Close')} aria-label={translate('关闭', 'Close')}><X size={18} /></button></div>
          {Boolean(permissionError) && <div className="auth-error" role="alert">{String(displayError(permissionError, translate('权限读取或保存失败。', 'Permissions could not be loaded or saved.')))}</div>}
          {permissionMessage && <div className="auth-success" role="status">{permissionMessage}</div>}
          {permissionState === 'loading' && <div className="admin-empty"><LoaderCircle className="admin-loading-icon" size={20} />{translate('正在读取权限…', 'Loading permissions…')}</div>}
          {permissionState === 'ready' && <><p className="admin-knowledge-permission-hint">{permissionInheritsBase ? translate('当前文件没有文件级规则，正在继承知识仓库权限。添加任意文件级规则后，将改为按文件规则执行。', 'This file has no file-level rules and currently inherits repository permissions. Adding any file-level rule switches it to file-specific access.') : translate('可按具体用户、部门、公司或角色授权。部门/公司规则会随账号属性变化自动生效。', 'Grant access to users, departments, companies, or roles. Department and company rules follow account attributes automatically.')}</p><label className="admin-knowledge-search admin-knowledge-permission-search"><Search size={17} aria-hidden="true" /><input value={permissionSearch} onChange={(event) => setPermissionSearch(event.target.value)} placeholder={translate('搜索用户、部门或公司', 'Search users, departments, or companies')} aria-label={translate('搜索用户、部门或公司', 'Search users, departments, or companies')} /></label><div className="admin-knowledge-permission-list">{permissionRows.map(({ account, permission }) => <div className={`admin-knowledge-permission-row ${permission ? 'is-selected' : ''}`} key={account.email}><label><input type="checkbox" checked={Boolean(permission)} onChange={() => togglePermission(account.email)} /><span className="admin-knowledge-avatar"><UserRound size={15} aria-hidden="true" /></span><span><strong>{account.display_name || account.email}</strong><small>{account.email}{account.department ? ` · ${account.department}` : ''}{account.company ? ` · ${account.company}` : ''}</small></span></label>{permission && <AdminSelect value={permission.level} onChange={(value) => changePermissionLevel(account.email.toLowerCase(), value as KnowledgePermissionLevel)} aria-label={translate(`${account.email} 的权限级别`, `${account.email} permission level`)} options={permissionLevelOptions} />}{account.registered && <button className="admin-knowledge-account-attributes-button" type="button" onClick={() => openAttributeEditor(account)}>{translate('维护属性', 'Edit attributes')}</button>}</div>)}{!permissionRows.length && <div className="admin-empty"><UsersRound size={20} aria-hidden="true" />{translate('没有可分配的用户。', 'No users are available.')}</div>}</div><div className="admin-knowledge-attribute-grants"><div className="admin-knowledge-attribute-grants-heading">{translate('按属性授权', 'Grant by attribute')}</div><div className="admin-knowledge-attribute-grants-form"><AdminSelect value={permissionSubjectType} onChange={(value) => { setPermissionSubjectType(value as KnowledgePermissionSubject); setPermissionSubjectId(''); }} aria-label={translate('属性类型', 'Attribute type')} options={attributeTypeOptions} /><label className="admin-knowledge-attribute-value"><span className="sr-only">{translate('属性值', 'Attribute value')}</span><input value={permissionSubjectId} onChange={(event) => setPermissionSubjectId(event.target.value)} list="admin-knowledge-document-attribute-values" aria-label={translate('属性值', 'Attribute value')} placeholder={translate('选择或输入属性值', 'Choose or enter an attribute value')} autoComplete="off" maxLength={200} /><datalist id="admin-knowledge-document-attribute-values">{attributeValues(permissionAccounts, permissionSubjectType).map((value) => <option value={value} key={value} />)}</datalist></label><small className="admin-knowledge-attribute-match">{permissionSubjectId ? translate(`${attributeMatchCount(permissionAccounts, permissionSubjectType, permissionSubjectId)} 个已注册账号匹配`, `${attributeMatchCount(permissionAccounts, permissionSubjectType, permissionSubjectId)} registered accounts match`) : translate('选择后可查看匹配人数', 'Choose a value to see matching accounts')}</small><button className="btn btn-secondary" type="button" onClick={addAttributePermission} disabled={!permissionSubjectId.trim()}>{translate('添加', 'Add')}</button></div>{attributePermissions.map((item) => <div className="admin-knowledge-attribute-grant" key={`${item.subject_type}:${item.subject_id}`}><span>{permissionSubjectLabel(item.subject_type, translate)} · <strong>{item.subject_id}</strong></span><AdminSelect value={item.level} onChange={(value) => setAttributePermissions((current) => current.map((candidate) => candidate === item ? { ...candidate, level: value as KnowledgePermissionLevel } : candidate))} aria-label={translate(`${item.subject_id} 权限级别`, `${item.subject_id} permission level`)} options={attributeLevelOptions} /><button className="icon-button" type="button" onClick={() => removeAttributePermission(item.subject_type || 'department', item.subject_id || '')} aria-label={translate('移除属性授权', 'Remove attribute grant')}><X size={15} /></button></div>)}</div><div className="admin-knowledge-permission-footer"><span>{translate(`${permissions.length + attributePermissions.length} 条授权`, `${permissions.length + attributePermissions.length} grants`)}</span><div><button className="btn btn-secondary" type="button" onClick={closePermissions} disabled={permissionBusy}>{translate('取消', 'Cancel')}</button><button className="btn btn-primary" type="button" onClick={() => void savePermissions()} disabled={permissionBusy}>{permissionBusy && <LoaderCircle className="admin-loading-icon" size={17} />}{translate('保存权限', 'Save permissions')}</button></div></div></>}
        </section>
      </div>}

      {permissionBase && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) closeBasePermissions(); }}>
        <section className="admin-knowledge-permission-dialog" role="dialog" aria-modal="true" aria-labelledby="admin-knowledge-base-permission-title">
          <div className="modal-title-row"><div><h2 id="admin-knowledge-base-permission-title">{translate('知识仓库权限', 'Repository permissions')}</h2><p>{permissionBase.name}</p></div><button className="icon-button" type="button" onClick={closeBasePermissions} disabled={basePermissionBusy} title={translate('关闭', 'Close')} aria-label={translate('关闭', 'Close')}><X size={18} /></button></div>
          {Boolean(basePermissionError) && <div className="auth-error" role="alert">{String(displayError(basePermissionError, translate('仓库权限读取或保存失败。', 'Repository permissions could not be loaded or saved.')))}</div>}
          {basePermissionMessage && <div className="auth-success" role="status">{basePermissionMessage}</div>}
          {basePermissionState === 'loading' && <div className="admin-empty"><LoaderCircle className="admin-loading-icon" size={20} />{translate('正在读取仓库权限…', 'Loading repository permissions…')}</div>}
          {basePermissionState === 'ready' && <><p className="admin-knowledge-permission-hint">{translate('可按具体用户、部门、公司或角色授权。未设置文件级规则时，文件继承这里的权限。', 'Grant access to users, departments, companies, or roles. Files inherit these grants until a file-level rule is set.')}</p><label className="admin-knowledge-search admin-knowledge-permission-search"><Search size={17} aria-hidden="true" /><input value={basePermissionSearch} onChange={(event) => setBasePermissionSearch(event.target.value)} placeholder={translate('搜索用户、部门或公司', 'Search users, departments, or companies')} aria-label={translate('搜索仓库用户、部门或公司', 'Search repository users, departments, or companies')} /></label><div className="admin-knowledge-permission-list">{basePermissionRows.map(({ account, permission }) => <div className={`admin-knowledge-permission-row ${permission ? 'is-selected' : ''}`} key={account.email}><label><input type="checkbox" checked={Boolean(permission)} onChange={() => toggleBasePermission(account.email)} /><span className="admin-knowledge-avatar"><UserRound size={15} aria-hidden="true" /></span><span><strong>{account.display_name || account.email}</strong><small>{account.email}{account.department ? ` · ${account.department}` : ''}{account.company ? ` · ${account.company}` : ''}</small></span></label>{permission && <AdminSelect value={permission.level} onChange={(value) => changeBasePermissionLevel(account.email.toLowerCase(), value as KnowledgePermissionLevel)} aria-label={translate(`${account.email} 的仓库权限级别`, `${account.email} repository permission level`)} options={permissionLevelOptions} />}{account.registered && <button className="admin-knowledge-account-attributes-button" type="button" onClick={() => openAttributeEditor(account)}>{translate('维护属性', 'Edit attributes')}</button>}</div>)}{!basePermissionRows.length && <div className="admin-empty"><UsersRound size={20} aria-hidden="true" />{translate('没有可分配的用户。', 'No users are available.')}</div>}</div><div className="admin-knowledge-attribute-grants"><div className="admin-knowledge-attribute-grants-heading">{translate('按属性授权', 'Grant by attribute')}</div><div className="admin-knowledge-attribute-grants-form"><AdminSelect value={basePermissionSubjectType} onChange={(value) => { setBasePermissionSubjectType(value as KnowledgePermissionSubject); setBasePermissionSubjectId(''); }} aria-label={translate('属性类型', 'Attribute type')} options={attributeTypeOptions} /><label className="admin-knowledge-attribute-value"><span className="sr-only">{translate('属性值', 'Attribute value')}</span><input value={basePermissionSubjectId} onChange={(event) => setBasePermissionSubjectId(event.target.value)} list="admin-knowledge-base-attribute-values" aria-label={translate('属性值', 'Attribute value')} placeholder={translate('选择或输入属性值', 'Choose or enter an attribute value')} autoComplete="off" maxLength={200} /><datalist id="admin-knowledge-base-attribute-values">{attributeValues(basePermissionAccounts, basePermissionSubjectType).map((value) => <option value={value} key={value} />)}</datalist></label><small className="admin-knowledge-attribute-match">{basePermissionSubjectId ? translate(`${attributeMatchCount(basePermissionAccounts, basePermissionSubjectType, basePermissionSubjectId)} 个已注册账号匹配`, `${attributeMatchCount(basePermissionAccounts, basePermissionSubjectType, basePermissionSubjectId)} registered accounts match`) : translate('选择后可查看匹配人数', 'Choose a value to see matching accounts')}</small><button className="btn btn-secondary" type="button" onClick={addBaseAttributePermission} disabled={!basePermissionSubjectId.trim()}>{translate('添加', 'Add')}</button></div>{baseAttributePermissions.map((item) => <div className="admin-knowledge-attribute-grant" key={`${item.subject_type}:${item.subject_id}`}><span>{permissionSubjectLabel(item.subject_type, translate)} · <strong>{item.subject_id}</strong></span><AdminSelect value={item.level} onChange={(value) => setBaseAttributePermissions((current) => current.map((candidate) => candidate === item ? { ...candidate, level: value as KnowledgePermissionLevel } : candidate))} aria-label={translate(`${item.subject_id} 权限级别`, `${item.subject_id} permission level`)} options={attributeLevelOptions} /><button className="icon-button" type="button" onClick={() => removeBaseAttributePermission(item.subject_type || 'department', item.subject_id || '')} aria-label={translate('移除属性授权', 'Remove attribute grant')}><X size={15} /></button></div>)}</div><div className="admin-knowledge-permission-footer"><span>{translate(`${basePermissions.length + baseAttributePermissions.length} 条授权`, `${basePermissions.length + baseAttributePermissions.length} grants`)}</span><div><button className="btn btn-secondary" type="button" onClick={closeBasePermissions} disabled={basePermissionBusy}>{translate('取消', 'Cancel')}</button><button className="btn btn-primary" type="button" onClick={() => void saveBasePermissions()} disabled={basePermissionBusy}>{basePermissionBusy && <LoaderCircle className="admin-loading-icon" size={17} />}{translate('保存权限', 'Save permissions')}</button></div></div></>}
        </section>
      </div>}

      {attributeAccount && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) closeAttributeEditor(); }}>
        <section className="admin-knowledge-account-dialog" role="dialog" aria-modal="true" aria-labelledby="admin-knowledge-account-title">
          <div className="modal-title-row"><div><h2 id="admin-knowledge-account-title">{translate('维护账号属性', 'Edit account attributes')}</h2><p>{attributeAccount.display_name || attributeAccount.email}</p></div><button className="icon-button" type="button" onClick={closeAttributeEditor} disabled={attributeBusy} title={translate('关闭', 'Close')} aria-label={translate('关闭', 'Close')}><X size={18} /></button></div>
          <p className="admin-knowledge-permission-hint">{translate('部门和公司属性会参与知识仓库的属性权限匹配。保存后该用户的旧登录会失效，需要重新登录。', 'Department and company attributes participate in knowledge access rules. Saving invalidates the user’s old sessions, so they must sign in again.')}</p>
          {Boolean(attributeError) && <div className="auth-error" role="alert">{String(displayError(attributeError, translate('账号属性保存失败。', 'Account attributes could not be saved.')))}</div>}
          {attributeMessage && <div className="auth-success" role="status">{attributeMessage}</div>}
          <div className="admin-knowledge-account-fields"><label><span>{translate('部门', 'Department')}</span><input value={attributeDepartment} onChange={(event) => setAttributeDepartment(event.target.value)} maxLength={200} placeholder={translate('例如：人力资源', 'e.g. Human Resources')} /></label><label><span>{translate('公司', 'Company')}</span><input value={attributeCompany} onChange={(event) => setAttributeCompany(event.target.value)} maxLength={200} placeholder={translate('例如：Bosch China', 'e.g. Bosch China')} /></label></div>
          <div className="admin-knowledge-permission-footer"><span>{attributeAccount.email}</span><div><button className="btn btn-secondary" type="button" onClick={closeAttributeEditor} disabled={attributeBusy}>{translate('取消', 'Cancel')}</button><button className="btn btn-primary" type="button" onClick={() => void saveAccountAttributes()} disabled={attributeBusy}>{attributeBusy && <LoaderCircle className="admin-loading-icon" size={17} />}{translate('保存属性', 'Save attributes')}</button></div></div>
        </section>
      </div>}
    </section>
  );
}
