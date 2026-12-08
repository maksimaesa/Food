import type {
  AppDatabase,
  CatalogCleanupPlan,
  InvoiceAiMatch,
  Product,
  User,
  WriteOffItem,
  WriteOffRequest,
} from '../types';

const SYNC_ROOM_KEY = 'staff_kitchen_sync_room_id';
export const DEFAULT_ROOM = 'smorrik-kitchen-irkutsk';
const AUTH_SESSION_KEY = 'smorrik_auth_session_v1';
const PENDING_REG_KEY = 'smorrik_pending_reg_v1';

interface SavedAuthSession {
  token: string;
  user: User;
}

export interface PendingRegistrationRecord {
  name: string;
  checkId?: string;
  createdAt: string;
}

function readSavedAuthSession(): SavedAuthSession | null {
  try {
    const raw = localStorage.getItem(AUTH_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedAuthSession>;
    if (
      parsed &&
      typeof parsed.token === 'string' &&
      parsed.token.length > 10 &&
      parsed.user &&
      typeof parsed.user.id === 'string' &&
      typeof parsed.user.name === 'string' &&
      (parsed.user.role === 'admin' || parsed.user.role === 'staff')
    ) {
      return { token: parsed.token, user: parsed.user };
    }
  } catch {
    // ignore
  }
  return null;
}

let inMemoryToken: string | null = readSavedAuthSession()?.token ?? null;

export function getSavedAuthSession(): SavedAuthSession | null {
  return readSavedAuthSession();
}

export function saveAuthSession(token: string, user: User, remember = true): void {
  inMemoryToken = token;
  if (!remember) {
    try {
      localStorage.removeItem(AUTH_SESSION_KEY);
    } catch {
      // ignore
    }
    return;
  }
  try {
    localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify({ token, user }));
  } catch {
    // ignore storage quota errors
  }
}

export function clearAuthSession(): void {
  inMemoryToken = null;
  try {
    localStorage.removeItem(AUTH_SESSION_KEY);
  } catch {
    // ignore
  }
}

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
  if (!token) {
    try {
      localStorage.removeItem(AUTH_SESSION_KEY);
    } catch {
      // ignore
    }
  }
}

export function getAuthToken(): string | null {
  if (!inMemoryToken) {
    inMemoryToken = readSavedAuthSession()?.token ?? null;
  }
  return inMemoryToken;
}

export function getAuthHeaders(): Record<string, string> {
  const token = getAuthToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function getPendingRegistration(): PendingRegistrationRecord | null {
  try {
    const raw = localStorage.getItem(PENDING_REG_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingRegistrationRecord>;
    if (parsed && typeof parsed.name === 'string' && parsed.name.trim()) {
      return {
        name: parsed.name.trim(),
        checkId: typeof parsed.checkId === 'string' ? parsed.checkId : undefined,
        createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date().toISOString(),
      };
    }
  } catch {
    // ignore
  }
  return null;
}

export function savePendingRegistration(record: PendingRegistrationRecord): void {
  try {
    localStorage.setItem(PENDING_REG_KEY, JSON.stringify(record));
  } catch {
    // ignore
  }
}

export function clearPendingRegistration(): void {
  try {
    localStorage.removeItem(PENDING_REG_KEY);
  } catch {
    // ignore
  }
}

export function getSyncRoomId(): string {
  try {
    const stored = localStorage.getItem(SYNC_ROOM_KEY);
    if (stored) return stored;
    localStorage.setItem(SYNC_ROOM_KEY, DEFAULT_ROOM);
    return DEFAULT_ROOM;
  } catch {
    return DEFAULT_ROOM;
  }
}

export function setSyncRoomId(roomId: string): void {
  try {
    localStorage.setItem(SYNC_ROOM_KEY, roomId.trim() || DEFAULT_ROOM);
  } catch {
    // ignore
  }
}

export function resetSyncRoomId(): void {
  setSyncRoomId(DEFAULT_ROOM);
}

export interface AuthStatus {
  needsAdminSetup: boolean;
  hasEnvAdminPasscode: boolean;
}

export async function parseJsonResponse<T>(res: Response, fallbackError: string): Promise<T> {
  const rawText = await res.text();
  const trimmed = rawText.trimStart();

  if (trimmed.startsWith('<')) {
    if (res.status === 401 || res.status === 403) {
      throw new Error('Сессия истекла. Обновите страницу и войдите снова.');
    }
    throw new Error(
      'Сервер вернул страницу вместо ответа API. Обновите страницу (или заново опубликуйте приложение, если открыта общая ссылка).'
    );
  }

  if (!trimmed) {
    if (!res.ok) {
      throw new Error(`${fallbackError} (HTTP ${res.status})`);
    }
    return {} as T;
  }

  try {
    return JSON.parse(trimmed) as T;
  } catch {
    throw new Error(`${fallbackError} (HTTP ${res.status})`);
  }
}

export async function fetchAuthStatus(): Promise<AuthStatus> {
  try {
    const res = await fetch('/api/auth/status');
    if (res.ok) {
      return await parseJsonResponse<AuthStatus>(res, 'Ошибка проверки статуса.');
    }
  } catch {
    // offline fallback
  }
  return { needsAdminSetup: false, hasEnvAdminPasscode: false };
}

export async function setupAdminAccount(payload: {
  name: string;
  password: string;
  adminPasscode?: string;
}): Promise<{ token: string; user: User }> {
  const res = await fetch('/api/auth/setup-admin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonResponse<{ token?: string; user?: User; error?: string }>(
    res,
    'Не удалось создать аккаунт администратора.'
  );
  if (!res.ok || !data.token || !data.user) {
    throw new Error(data.error || 'Не удалось создать аккаунт администратора.');
  }
  return { token: data.token, user: data.user };
}

export interface RegisterResult {
  pendingApproval: boolean;
  checkId?: string;
  name?: string;
  message?: string;
  token?: string;
  user?: User;
}

export async function registerStaffAccount(payload: {
  name: string;
  password: string;
}): Promise<RegisterResult> {
  const res = await fetch('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonResponse<{
    pendingApproval?: boolean;
    checkId?: string;
    name?: string;
    message?: string;
    token?: string;
    user?: User;
    error?: string;
  }>(res, 'Не удалось зарегистрироваться.');
  if (!res.ok) {
    if (data.pendingApproval && data.checkId) {
      savePendingRegistration({
        name: data.name || payload.name,
        checkId: data.checkId,
        createdAt: new Date().toISOString(),
      });
    }
    throw new Error(data.error || 'Не удалось зарегистрироваться.');
  }
  if (data.pendingApproval) {
    savePendingRegistration({
      name: data.name || payload.name,
      checkId: data.checkId,
      createdAt: new Date().toISOString(),
    });
    return {
      pendingApproval: true,
      checkId: data.checkId,
      name: data.name || payload.name,
      message: data.message || 'Заявка на регистрацию отправлена на одобрение администратору.',
    };
  }
  if (!data.token || !data.user) {
    throw new Error(data.error || 'Не удалось зарегистрироваться.');
  }
  return { pendingApproval: false, token: data.token, user: data.user };
}

export async function fetchRegistrationStatus(checkId: string): Promise<{
  status: 'pending' | 'active' | 'rejected' | 'not_found';
  name?: string;
} | null> {
  try {
    const res = await fetch(
      `/api/auth/registration-status?checkId=${encodeURIComponent(checkId)}`,
      { cache: 'no-store' }
    );
    if (!res.ok) return null;
    const data = await parseJsonResponse<{
      status?: 'pending' | 'active' | 'rejected' | 'not_found';
      name?: string;
    }>(res, 'Ошибка проверки статуса заявки.');
    if (!data.status) return null;
    return { status: data.status, name: data.name };
  } catch {
    return null;
  }
}

export async function loginAccount(payload: {
  name: string;
  password: string;
}): Promise<{ token: string; user: User }> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonResponse<{
    token?: string;
    user?: User;
    error?: string;
    pendingApproval?: boolean;
    checkId?: string;
    name?: string;
  }>(res, 'Неверное имя или пароль.');
  if (!res.ok || !data.token || !data.user) {
    if (data.pendingApproval && data.checkId) {
      savePendingRegistration({
        name: data.name || payload.name,
        checkId: data.checkId,
        createdAt: new Date().toISOString(),
      });
    }
    throw new Error(data.error || 'Неверное имя или пароль.');
  }
  clearPendingRegistration();
  return { token: data.token, user: data.user };
}

export async function verifyCurrentSession(): Promise<{
  status: 'valid' | 'invalid' | 'offline';
  user?: User;
}> {
  const token = getAuthToken();
  if (!token) return { status: 'invalid' };
  try {
    const res = await fetch('/api/auth/me', {
      headers: getAuthHeaders(),
      cache: 'no-store',
    });
    if (res.status === 401 || res.status === 403) {
      return { status: 'invalid' };
    }
    if (!res.ok) {
      return { status: 'offline' };
    }
    const json = await parseJsonResponse<{ user?: User }>(res, 'Ошибка проверки сессии.');
    if (json.user) {
      return { status: 'valid', user: json.user };
    }
    return { status: 'invalid' };
  } catch {
    return { status: 'offline' };
  }
}

export async function fetchCloudDatabase(
  roomId: string,
  onAuthExpired?: () => void
): Promise<AppDatabase | null> {
  if (!getAuthToken()) return null;
  try {
    const res = await fetch(`/api/sync?room=${encodeURIComponent(roomId)}`, {
      headers: getAuthHeaders(),
      cache: 'no-store',
    });
    if (res.status === 401) {
      onAuthExpired?.();
      return null;
    }
    if (!res.ok) return null;
    const data = await parseJsonResponse<AppDatabase>(res, 'Ошибка синхронизации.');
    if (data && Array.isArray(data.products)) {
      return data;
    }
  } catch {
    // offline
  }
  return null;
}

export function subscribeToCloudRoom(
  roomId: string,
  onData: (db: AppDatabase) => void,
  onUsersUpdated?: () => void,
  onAuthExpired?: () => void
): () => void {
  let active = true;
  let controller: AbortController | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;

  const connect = async () => {
    if (!active || !getAuthToken()) return;
    controller = new AbortController();

    try {
      const res = await fetch(`/api/sync/stream?room=${encodeURIComponent(roomId)}`, {
        headers: {
          ...getAuthHeaders(),
          Accept: 'text/event-stream',
        },
        cache: 'no-store',
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        if (res.status === 401 || res.status === 403) {
          onAuthExpired?.();
          return;
        }
        throw new Error(`SSE status ${res.status}`);
      }

      attempt = 0;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (active) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let boundaryIdx: number;
        while ((boundaryIdx = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, boundaryIdx);
          buffer = buffer.slice(boundaryIdx + 2);

          if (!frame || frame.startsWith(':')) continue;

          let eventName = 'message';
          const dataLines: string[] = [];
          for (const line of frame.split('\n')) {
            if (line.startsWith('event:')) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trim());
            }
          }

          if (eventName === 'sync' && dataLines.length > 0) {
            try {
              const parsed = JSON.parse(dataLines.join('\n')) as AppDatabase;
              if (parsed && Array.isArray(parsed.products)) {
                onData(parsed);
              }
            } catch {
              // ignore malformed frame
            }
          } else if (eventName === 'users_updated') {
            onUsersUpdated?.();
          }
        }
      }
    } catch {
      // Ignore abort errors on unmount or trigger reconnect below
    }

    if (active && inMemoryToken) {
      attempt += 1;
      const delay = Math.min(10000, 1000 * attempt);
      reconnectTimer = setTimeout(() => {
        void connect();
      }, delay);
    }
  };

  void connect();

  return () => {
    active = false;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (controller) controller.abort();
  };
}

export async function pushCloudDatabase(roomId: string, data: AppDatabase): Promise<boolean> {
  if (!inMemoryToken) return false;
  try {
    const res = await fetch('/api/sync', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
      body: JSON.stringify({ roomId, data }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function submitWriteOffRequest(
  roomId: string,
  payload: {
    dateKey: string;
    staffCount: number;
    comment: string;
    items: WriteOffItem[];
  }
): Promise<{ ok: boolean; request?: WriteOffRequest; data?: AppDatabase; error?: string }> {
  try {
    const res = await fetch('/api/requests', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
      body: JSON.stringify({ roomId, ...payload }),
    });
    const json = await parseJsonResponse<{
      ok?: boolean;
      request?: WriteOffRequest;
      data?: AppDatabase;
      error?: string;
    }>(res, 'Не удалось отправить заявку.');
    if (!res.ok) {
      return { ok: false, error: json.error || 'Не удалось отправить заявку.' };
    }
    return { ok: true, request: json.request, data: json.data };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : 'Нет связи с сервером.' };
  }
}

export async function decideWriteOffRequest(
  roomId: string,
  requestId: string,
  decision: 'approve' | 'reject'
): Promise<{ ok: boolean; data?: AppDatabase; error?: string }> {
  try {
    const res = await fetch(`/api/requests/${encodeURIComponent(requestId)}/decision`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
      body: JSON.stringify({ roomId, decision }),
    });
    const json = await parseJsonResponse<{
      ok?: boolean;
      data?: AppDatabase;
      error?: string;
    }>(res, 'Не удалось обработать заявку.');
    if (!res.ok) {
      return { ok: false, error: json.error || 'Не удалось обработать заявку.' };
    }
    return { ok: true, data: json.data };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : 'Нет связи с сервером.' };
  }
}

export async function deleteWriteOffRequest(
  roomId: string,
  requestId: string
): Promise<{ ok: boolean; data?: AppDatabase; error?: string }> {
  try {
    const res = await fetch(
      `/api/requests/${encodeURIComponent(requestId)}?room=${encodeURIComponent(roomId)}`,
      {
        method: 'DELETE',
        headers: {
          ...getAuthHeaders(),
        },
      }
    );
    const json = await parseJsonResponse<{
      ok?: boolean;
      data?: AppDatabase;
      error?: string;
    }>(res, 'Не удалось удалить заявку.');
    if (!res.ok) {
      return { ok: false, error: json.error || 'Не удалось удалить заявку.' };
    }
    return { ok: true, data: json.data };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : 'Нет связи с сервером.' };
  }
}

export interface ManagedUser {
  id: string;
  name: string;
  role: 'admin' | 'staff';
  status: 'active' | 'pending' | 'rejected';
  createdAt: string;
}

export async function fetchManagedUsers(onAuthExpired?: () => void): Promise<ManagedUser[]> {
  if (!getAuthToken()) return [];
  try {
    const res = await fetch('/api/auth/users', {
      headers: { ...getAuthHeaders() },
      cache: 'no-store',
    });
    if (res.status === 401) {
      onAuthExpired?.();
      return [];
    }
    if (!res.ok) return [];
    const json = await parseJsonResponse<{ users?: ManagedUser[] }>(
      res,
      'Не удалось загрузить список сотрудников.'
    );
    return Array.isArray(json.users) ? json.users : [];
  } catch {
    return [];
  }
}

export async function decideUserRegistration(
  userId: string,
  decision: 'approve' | 'reject'
): Promise<{ ok: boolean; users?: ManagedUser[]; error?: string }> {
  try {
    const res = await fetch(`/api/auth/users/${encodeURIComponent(userId)}/decision`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
      body: JSON.stringify({ decision }),
    });
    const json = await parseJsonResponse<{ ok?: boolean; users?: ManagedUser[]; error?: string }>(
      res,
      'Не удалось обновить статус сотрудника.'
    );
    if (!res.ok) {
      return { ok: false, error: json.error || 'Не удалось обновить статус сотрудника.' };
    }
    return { ok: true, users: json.users };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : 'Нет связи с сервером.' };
  }
}

export async function deleteManagedUser(
  userId: string
): Promise<{ ok: boolean; users?: ManagedUser[]; error?: string }> {
  try {
    const res = await fetch(`/api/auth/users/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
      headers: { ...getAuthHeaders() },
    });
    const json = await parseJsonResponse<{ ok?: boolean; users?: ManagedUser[]; error?: string }>(
      res,
      'Не удалось удалить пользователя.'
    );
    if (!res.ok) {
      return { ok: false, error: json.error || 'Не удалось удалить пользователя.' };
    }
    return { ok: true, users: json.users };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : 'Нет связи с сервером.' };
  }
}

export async function requestCatalogCleanup(products: Product[]): Promise<CatalogCleanupPlan> {
  const res = await fetch('/api/catalog-cleanup', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify({
      products: products.map((p) => ({
        id: p.id,
        name: p.name,
        unit: p.unit,
        category: p.category,
        price: p.price,
        aliases: p.aliases ?? [],
      })),
    }),
  });
  const json = await parseJsonResponse<Partial<CatalogCleanupPlan> & { error?: string }>(
    res,
    'Не удалось проанализировать справочник.'
  );
  if (!res.ok) {
    throw new Error(json.error || 'Не удалось проанализировать справочник.');
  }
  return {
    categoryUpdates: Array.isArray(json.categoryUpdates) ? json.categoryUpdates : [],
    mergeGroups: Array.isArray(json.mergeGroups) ? json.mergeGroups : [],
  };
}

export async function requestInvoiceMatch(
  items: Array<{ rowId: string; name: string; unit: string }>,
  catalog: Product[]
): Promise<InvoiceAiMatch[]> {
  try {
    const res = await fetch('/api/invoice-match', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
      body: JSON.stringify({
        items,
        catalog: catalog.map((p) => ({
          id: p.id,
          name: p.name,
          unit: p.unit,
          category: p.category,
          aliases: p.aliases ?? [],
        })),
      }),
    });
    if (!res.ok) return [];
    const json = await parseJsonResponse<{ matches?: InvoiceAiMatch[] }>(
      res,
      'Ошибка сопоставления.'
    );
    return Array.isArray(json.matches) ? json.matches : [];
  } catch {
    return [];
  }
}

export interface StaffChatHistoryItem {
  role: 'user' | 'assistant';
  text: string;
}

export interface StaffChatResponse {
  reply: string;
  modelUsed: string;
  reasoningLevel: 'high' | 'xhigh' | 'standard';
}

export async function sendStaffChatMessage(payload: {
  messages: StaffChatHistoryItem[];
  deepReasoning?: boolean;
  roomId?: string;
  image?: { mimeType: string; base64Data: string } | null;
}): Promise<StaffChatResponse> {
  const res = await fetch('/api/staff-chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(payload),
  });
  const json = await parseJsonResponse<Partial<StaffChatResponse> & { error?: string }>(
    res,
    'Не удалось получить ответ от ИИ-помощника.'
  );
  if (!res.ok || !json.reply) {
    throw new Error(json.error || 'Не удалось получить ответ от ИИ-помощника.');
  }
  return {
    reply: json.reply,
    modelUsed: json.modelUsed || 'gemini-4-hydrogen',
    reasoningLevel: json.reasoningLevel || 'high',
  };
}

export interface TeamChatMessage {
  id: string;
  clientMsgId?: string;
  senderId: string;
  senderName: string;
  senderRole: 'admin' | 'staff';
  text: string;
  createdAt: string;
}

export interface OnlineUserPresence {
  id: string;
  name: string;
  role: 'admin' | 'staff';
  connectedAt: string;
  connectionsCount: number;
}

export function getTeamChatWsUrl(roomId: string): string | null {
  const token = getAuthToken();
  if (!token || typeof window === 'undefined') return null;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/team?room=${encodeURIComponent(roomId)}&token=${encodeURIComponent(token)}`;
}

export async function fetchTeamChatSnapshot(
  roomId: string
): Promise<{ messages: TeamChatMessage[]; onlineUsers: OnlineUserPresence[] } | null> {
  if (!getAuthToken()) return null;
  try {
    const res = await fetch(`/api/team-chat?room=${encodeURIComponent(roomId)}`, {
      headers: { ...getAuthHeaders() },
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const json = await parseJsonResponse<{
      messages?: TeamChatMessage[];
      onlineUsers?: OnlineUserPresence[];
    }>(res, 'Не удалось загрузить чат.');
    return {
      messages: Array.isArray(json.messages) ? json.messages : [],
      onlineUsers: Array.isArray(json.onlineUsers) ? json.onlineUsers : [],
    };
  } catch {
    return null;
  }
}

export async function postTeamChatMessageRest(
  roomId: string,
  text: string,
  clientMsgId?: string
): Promise<TeamChatMessage | null> {
  const res = await fetch('/api/team-chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify({ roomId, text, clientMsgId }),
  });
  if (!res.ok) return null;
  const json = await parseJsonResponse<{ message?: TeamChatMessage }>(
    res,
    'Не удалось отправить сообщение.'
  );
  return json.message ?? null;
}

export async function deleteTeamChatMessageRest(roomId: string, messageId: string): Promise<boolean> {
  try {
    const res = await fetch(
      `/api/team-chat/${encodeURIComponent(messageId)}?room=${encodeURIComponent(roomId)}`,
      {
        method: 'DELETE',
        headers: { ...getAuthHeaders() },
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}

export interface StaffAiInquiry {
  id: string;
  userId: string;
  userName: string;
  userRole: 'admin' | 'staff';
  prompt: string;
  reply: string;
  hasImage: boolean;
  modelUsed: string;
  createdAt: string;
}

export async function fetchAdminAiLog(roomId: string): Promise<StaffAiInquiry[]> {
  if (!getAuthToken()) return [];
  try {
    const res = await fetch(`/api/staff-chat/admin-log?roomId=${encodeURIComponent(roomId)}`, {
      headers: { ...getAuthHeaders() },
      cache: 'no-store',
    });
    if (!res.ok) return [];
    const json = await parseJsonResponse<{ inquiries?: StaffAiInquiry[] }>(
      res,
      'Не удалось загрузить лог ИИ-запросов.'
    );
    return Array.isArray(json.inquiries) ? json.inquiries : [];
  } catch {
    return [];
  }
}

export async function deleteAdminAiLogInquiry(
  roomId: string,
  inquiryId?: string
): Promise<boolean> {
  try {
    const res = await fetch('/api/staff-chat/admin-log', {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
      body: JSON.stringify({ roomId, inquiryId }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

