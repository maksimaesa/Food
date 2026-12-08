import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { WebSocketServer, type WebSocket } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, 'data');
const DEFAULT_ROOM_ID = 'smorrik-kitchen-irkutsk';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days

function loadOrCreateSessionSecret(): string {
  const fromEnv = process.env.SESSION_SECRET?.trim();
  if (fromEnv) return fromEnv;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const secretPath = path.join(DATA_DIR, '.session-secret');
    if (fs.existsSync(secretPath)) {
      const existing = fs.readFileSync(secretPath, 'utf8').trim();
      if (existing.length >= 32) {
        return existing;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretPath, generated, { encoding: 'utf8', mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const SESSION_SECRET = loadOrCreateSessionSecret();

type UserRole = 'admin' | 'staff';
type UserAccountStatus = 'active' | 'pending' | 'rejected';

interface StoredUser {
  id: string;
  name: string;
  nameLower: string;
  role: UserRole;
  status?: UserAccountStatus;
  pendingCheckId?: string;
  passwordHash: string;
  createdAt: string;
}

interface PublicUser {
  id: string;
  name: string;
  role: UserRole;
}

interface ManagedUserSummary {
  id: string;
  name: string;
  role: UserRole;
  status: UserAccountStatus;
  createdAt: string;
}

interface ValidatedWriteOffItem {
  productId: string;
  productName: string;
  unit: string;
  category: string;
  quantity: number;
  unitPrice: number;
  total: number;
}

interface StoredWriteOffRequest {
  id: string;
  createdAt: string;
  dateKey: string;
  staffCount: number;
  comment: string;
  items: ValidatedWriteOffItem[];
  totalAmount: number;
  authorId?: string;
  authorName: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewedAt?: string;
  reviewedBy?: string;
}

interface StoredRoomDatabase {
  version: number;
  updatedAt: string;
  products: unknown[];
  writeOffs: unknown[];
  requests: StoredWriteOffRequest[];
  ocrLogs: unknown[];
}

interface AuthenticatedRequest extends Request {
  authUser?: PublicUser;
}

interface TeamChatMessage {
  id: string;
  clientMsgId?: string;
  senderId: string;
  senderName: string;
  senderRole: UserRole;
  text: string;
  createdAt: string;
}

interface OnlineUserPresence {
  id: string;
  name: string;
  role: UserRole;
  connectedAt: string;
  connectionsCount: number;
}

interface TeamWsClient {
  ws: WebSocket;
  user: PublicUser;
  room: string;
  connectedAt: string;
  isAlive: boolean;
}

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function resolveSafeDataPath(fileName: string): string {
  ensureDataDir();
  const resolved = path.resolve(DATA_DIR, fileName);
  if (!resolved.startsWith(DATA_DIR + path.sep)) {
    throw new Error('Invalid data file path');
  }
  return resolved;
}

function sanitizeRoomId(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_ROOM_ID;
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleaned || cleaned.length > 64) return DEFAULT_ROOM_ID;
  return cleaned;
}

function readJsonFile<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeJsonFileAtomic(filePath: string, data: unknown): void {
  ensureDataDir();
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function getUsersFilePath(): string {
  return resolveSafeDataPath('users.json');
}

function loadUsers(): StoredUser[] {
  const data = readJsonFile<{ users?: StoredUser[] }>(getUsersFilePath());
  return Array.isArray(data?.users) ? data.users : [];
}

function saveUsers(users: StoredUser[]): void {
  writeJsonFileAtomic(getUsersFilePath(), { users });
}

function getRoomFilePath(roomId: string): string {
  const safeRoom = sanitizeRoomId(roomId);
  return resolveSafeDataPath(`room-${safeRoom}.json`);
}

function loadRoomData(roomId: string): StoredRoomDatabase | null {
  const data = readJsonFile<StoredRoomDatabase>(getRoomFilePath(roomId));
  if (!data || !Array.isArray(data.products)) return null;
  return {
    version: typeof data.version === 'number' ? data.version : 1,
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : new Date().toISOString(),
    products: Array.isArray(data.products) ? data.products : [],
    writeOffs: Array.isArray(data.writeOffs) ? data.writeOffs : [],
    requests: Array.isArray(data.requests) ? data.requests : [],
    ocrLogs: Array.isArray(data.ocrLogs) ? data.ocrLogs : [],
  };
}

const roomSubscribers = new Map<string, Set<Response>>();

function broadcastRoomUpdate(roomId: string, data: StoredRoomDatabase): void {
  const safeRoom = sanitizeRoomId(roomId);
  const subs = roomSubscribers.get(safeRoom);
  if (!subs || subs.size === 0) return;
  const payload = `event: sync\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of subs) {
    try {
      res.write(payload);
    } catch {
      subs.delete(res);
    }
  }
}

function broadcastUsersUpdated(): void {
  const payload = `event: users_updated\ndata: {}\n\n`;
  for (const subs of roomSubscribers.values()) {
    for (const res of subs) {
      try {
        res.write(payload);
      } catch {
        subs.delete(res);
      }
    }
  }
}

function getChatFilePath(roomId: string): string {
  const safeRoom = sanitizeRoomId(roomId);
  return resolveSafeDataPath(`chat-${safeRoom}.json`);
}

function loadRoomChat(roomId: string): TeamChatMessage[] {
  const data = readJsonFile<{ messages?: TeamChatMessage[] }>(getChatFilePath(roomId));
  if (!Array.isArray(data?.messages)) return [];
  return data.messages.filter(
    (m): m is TeamChatMessage =>
      Boolean(m) &&
      typeof m.id === 'string' &&
      typeof m.senderId === 'string' &&
      typeof m.senderName === 'string' &&
      typeof m.text === 'string' &&
      typeof m.createdAt === 'string'
  );
}

function saveRoomChat(roomId: string, messages: TeamChatMessage[]): void {
  writeJsonFileAtomic(getChatFilePath(roomId), { messages: messages.slice(-200) });
}

interface StaffAiInquiry {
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

function getAiAuditFilePath(roomId: string): string {
  const safeRoom = sanitizeRoomId(roomId);
  return resolveSafeDataPath(`ai-audit-${safeRoom}.json`);
}

function loadRoomAiAudit(roomId: string): StaffAiInquiry[] {
  const data = readJsonFile<{ inquiries?: StaffAiInquiry[] }>(getAiAuditFilePath(roomId));
  if (!Array.isArray(data?.inquiries)) return [];
  return data.inquiries.filter(
    (item): item is StaffAiInquiry =>
      Boolean(item) &&
      typeof item.id === 'string' &&
      typeof item.userId === 'string' &&
      typeof item.userName === 'string' &&
      typeof item.prompt === 'string' &&
      typeof item.reply === 'string' &&
      typeof item.createdAt === 'string'
  );
}

function recordRoomAiInquiry(roomId: string, inquiry: StaffAiInquiry): void {
  const list = loadRoomAiAudit(roomId);
  list.unshift(inquiry);
  writeJsonFileAtomic(getAiAuditFilePath(roomId), { inquiries: list.slice(0, 500) });
}

function clearRoomAiAudit(roomId: string, inquiryId?: string): void {
  if (inquiryId) {
    const list = loadRoomAiAudit(roomId).filter((i) => i.id !== inquiryId);
    writeJsonFileAtomic(getAiAuditFilePath(roomId), { inquiries: list });
  } else {
    writeJsonFileAtomic(getAiAuditFilePath(roomId), { inquiries: [] });
  }
}

function broadcastAiInquiryToAdmins(roomId: string, inquiry: StaffAiInquiry): void {
  const safeRoom = sanitizeRoomId(roomId);
  const clients = roomWsClients.get(safeRoom);
  if (!clients || clients.size === 0) return;
  const serialized = JSON.stringify({ type: 'ai:inquiry', inquiry });
  for (const client of clients) {
    if (client.user.role === 'admin' && client.ws.readyState === 1) {
      try {
        client.ws.send(serialized);
      } catch {
        // Ignore broken socket
      }
    }
  }
}

const roomWsClients = new Map<string, Set<TeamWsClient>>();

function getOnlineUsersInRoom(roomId: string): OnlineUserPresence[] {
  const safeRoom = sanitizeRoomId(roomId);
  const clients = roomWsClients.get(safeRoom);
  if (!clients || clients.size === 0) return [];

  const byUserId = new Map<string, OnlineUserPresence>();
  for (const client of clients) {
    const existing = byUserId.get(client.user.id);
    if (existing) {
      existing.connectionsCount += 1;
      if (client.connectedAt < existing.connectedAt) {
        existing.connectedAt = client.connectedAt;
      }
    } else {
      byUserId.set(client.user.id, {
        id: client.user.id,
        name: client.user.name,
        role: client.user.role,
        connectedAt: client.connectedAt,
        connectionsCount: 1,
      });
    }
  }

  return Array.from(byUserId.values()).sort((a, b) => {
    if (a.role !== b.role) return a.role === 'admin' ? -1 : 1;
    return a.name.localeCompare(b.name, 'ru');
  });
}

function broadcastWsToRoom(roomId: string, eventPayload: Record<string, unknown>): void {
  const safeRoom = sanitizeRoomId(roomId);
  const clients = roomWsClients.get(safeRoom);
  if (!clients || clients.size === 0) return;
  const serialized = JSON.stringify(eventPayload);
  for (const client of clients) {
    if (client.ws.readyState === 1) {
      try {
        client.ws.send(serialized);
      } catch {
        // Ignore broken sockets; close/heartbeat cleans them up
      }
    }
  }
}

function broadcastRoomPresence(roomId: string): void {
  broadcastWsToRoom(roomId, {
    type: 'presence:update',
    onlineUsers: getOnlineUsersInRoom(roomId),
  });
}

function toManagedUsersList(users: StoredUser[]): ManagedUserSummary[] {
  const orderRank: Record<UserAccountStatus, number> = {
    pending: 0,
    active: 1,
    rejected: 2,
  };
  return users
    .map((u) => ({
      id: u.id,
      name: u.name,
      role: u.role,
      status: u.status ?? 'active',
      createdAt: u.createdAt,
    }))
    .sort((a, b) => {
      const rankDiff = orderRank[a.status] - orderRank[b.status];
      if (rankDiff !== 0) return rankDiff;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
}

function saveRoomData(roomId: string, data: StoredRoomDatabase): void {
  writeJsonFileAtomic(getRoomFilePath(roomId), data);
  broadcastRoomUpdate(roomId, data);
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function safeTimingEqualStrings(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexHash] = parts;
  if (!salt || !hexHash) return false;
  try {
    const expectedBuf = Buffer.from(hexHash, 'hex');
    const actualBuf = crypto.scryptSync(password, salt, 64);
    if (expectedBuf.length !== actualBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, actualBuf);
  } catch {
    return false;
  }
}

function issueAuthToken(user: PublicUser): string {
  const payload = {
    uid: user.id,
    name: user.name,
    role: user.role,
    exp: Date.now() + SESSION_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyAuthToken(token: string): PublicUser | null {
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;
  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!encoded || !sig) return null;

  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  if (!safeTimingEqualStrings(sig, expectedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      uid?: string;
      name?: string;
      role?: UserRole;
      exp?: number;
    };
    if (!parsed.uid || !parsed.exp || parsed.exp < Date.now()) {
      return null;
    }
    const users = loadUsers();
    const matched = users.find((u) => u.id === parsed.uid);
    if (!matched || (matched.status ?? 'active') !== 'active') return null;
    return {
      id: matched.id,
      name: matched.name,
      role: matched.role,
    };
  } catch {
    return null;
  }
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Требуется вход в систему.' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  const user = verifyAuthToken(token);
  if (!user) {
    res.status(401).json({ error: 'Сессия истекла или недействительна. Войдите снова.' });
    return;
  }
  req.authUser = user;
  next();
}

function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    if (req.authUser?.role !== 'admin') {
      res.status(403).json({ error: 'Доступ запрещён: действие разрешено только администратору.' });
      return;
    }
    next();
  });
}

function roundMoneyServer(value: number): number {
  return Math.round(value * 100) / 100;
}

function roundQtyServer(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function roundUnitPriceServer(value: number, unit: string): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  if (unit === 'г' || unit === 'мл') {
    return Math.round(value * 10000) / 10000;
  }
  return roundMoneyServer(value);
}

function extractPackGramsServer(name: string): number | null {
  const s = name.toLowerCase().replace(/ё/g, 'е').trim();
  if (!s) return null;

  const normalize = (value: number, rawUnit: string): number | null => {
    const u = rawUnit.toLowerCase();
    if (u === 'кг' || u === 'kg' || u === 'л' || u.startsWith('литр')) {
      const g = Math.round(value * 1000);
      return g > 0 && g <= 100000 ? g : null;
    }
    if (u === 'г' || u === 'гр' || u.startsWith('грамм') || u === 'мл' || u === 'ml') {
      const g = Math.round(value);
      return g > 0 && g <= 100000 ? g : null;
    }
    return null;
  };

  const multi = s.match(
    /(?:^|[^0-9.,]|[а-яёa-z]\.)(\d+(?:[.,]\d+)?)\s*[xх*×]\s*(\d+(?:[.,]\d+)?)\s*(кг|kg|гр|г|грамм\w*|мл|ml|литр\w*|л)(?=$|[^а-яёa-z%])/i
  );
  if (multi) {
    const count = Number(multi[1].replace(',', '.'));
    const partVal = Number(multi[2].replace(',', '.'));
    if (Number.isFinite(count) && Number.isFinite(partVal) && count > 0 && count <= 100 && partVal > 0) {
      return normalize(count * partVal, multi[3]);
    }
  }

  const singleRe =
    /(?:^|[^0-9.,]|[а-яёa-z]\.)(\d+(?:[.,]\d+)?)\s*(кг|kg|гр|г|грамм\w*|мл|ml|литр\w*|л)(?=$|[^а-яёa-z%])/gi;
  let last: RegExpExecArray | null = null;
  let m: RegExpExecArray | null;
  while ((m = singleRe.exec(s)) !== null) {
    const nextChar = s[m.index + m[0].length] ?? '';
    if (nextChar === '%') continue;
    const valCheck = Number(m[1].replace(',', '.'));
    if (m[2].toLowerCase().startsWith('г') && valCheck >= 1990 && valCheck <= 2100 && Number.isInteger(valCheck)) {
      continue;
    }
    last = m;
  }
  if (!last) return null;
  const val = Number(last[1].replace(',', '.'));
  if (!Number.isFinite(val) || val <= 0 || val > 50000) return null;
  return normalize(val, last[2]);
}

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'application/pdf',
]);

const MAX_BASE64_BYTES = 12 * 1024 * 1024; // ~12 MB decoded limit

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function startServer() {
  ensureDataDir();
  const app = express();
  app.use(express.json({ limit: '16mb' }));
  app.use('/api', (req, res, next) => {
    if (req.path !== '/sync/stream') {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Authentication & Registration Routes
  app.get('/api/auth/status', (_req, res) => {
    const users = loadUsers();
    const hasAdmin = users.some((u) => u.role === 'admin');
    const hasEnvAdminPasscode = Boolean(process.env.ADMIN_PASSCODE?.trim());
    res.json({
      needsAdminSetup: !hasAdmin,
      hasEnvAdminPasscode,
    });
  });

  app.post('/api/auth/setup-admin', (req, res) => {
    const body = req.body as {
      name?: unknown;
      password?: unknown;
      adminPasscode?: unknown;
    };
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (name.length < 2 || name.length > 60) {
      res.status(400).json({ error: 'Имя должно содержать от 2 до 60 символов.' });
      return;
    }
    if (password.length < 4 || password.length > 100) {
      res.status(400).json({ error: 'Пароль должен содержать минимум 4 символа.' });
      return;
    }

    const users = loadUsers();
    if (users.some((u) => u.role === 'admin')) {
      res.status(403).json({ error: 'Администратор уже создан. Войдите под своей учётной записью.' });
      return;
    }

    const envPasscode = process.env.ADMIN_PASSCODE?.trim();
    if (envPasscode) {
      const provided = typeof body.adminPasscode === 'string' ? body.adminPasscode.trim() : '';
      if (!provided || !safeTimingEqualStrings(provided, envPasscode)) {
        res.status(403).json({ error: 'Неверный код администратора.' });
        return;
      }
    }

    const nameLower = name.toLowerCase();
    if (users.some((u) => u.nameLower === nameLower)) {
      res.status(409).json({ error: 'Пользователь с таким именем уже существует.' });
      return;
    }

    const created: StoredUser = {
      id: `usr-${crypto.randomUUID()}`,
      name,
      nameLower,
      role: 'admin',
      status: 'active',
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(),
    };

    saveUsers([...users, created]);
    const publicUser: PublicUser = { id: created.id, name: created.name, role: created.role };
    const token = issueAuthToken(publicUser);
    res.status(201).json({ token, user: publicUser });
  });

  app.post('/api/auth/register', (req, res) => {
    const body = req.body as {
      name?: unknown;
      password?: unknown;
    };
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (name.length < 2 || name.length > 60) {
      res.status(400).json({ error: 'Имя должно содержать от 2 до 60 символов.' });
      return;
    }
    if (password.length < 4 || password.length > 100) {
      res.status(400).json({ error: 'Пароль должен содержать минимум 4 символа.' });
      return;
    }

    const users = loadUsers();
    const nameLower = name.toLowerCase();
    const existingUser = users.find((u) => u.nameLower === nameLower);
    if (existingUser) {
      const existingStatus = existingUser.status ?? 'active';
      if (existingStatus === 'pending') {
        let checkId = existingUser.pendingCheckId;
        if (!checkId) {
          checkId = crypto.randomUUID();
          saveUsers(
            users.map((u) => (u.id === existingUser.id ? { ...u, pendingCheckId: checkId } : u))
          );
        }
        res.status(409).json({
          error: 'Заявка с этим именем уже отправлена и ожидает одобрения администратора.',
          pendingApproval: true,
          checkId,
          name: existingUser.name,
        });
        return;
      }
      if (existingStatus === 'rejected') {
        res.status(409).json({
          error: 'Заявка с этим именем была отклонена. Обратитесь к администратору.',
        });
        return;
      }
      res.status(409).json({ error: 'Сотрудник с таким именем уже зарегистрирован.' });
      return;
    }

    // Public registration creates a pending 'staff' account awaiting admin approval
    const pendingCheckId = crypto.randomUUID();
    const created: StoredUser = {
      id: `usr-${crypto.randomUUID()}`,
      name,
      nameLower,
      role: 'staff',
      status: 'pending',
      pendingCheckId,
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(),
    };

    saveUsers([...users, created]);
    broadcastUsersUpdated();
    res.status(201).json({
      pendingApproval: true,
      checkId: pendingCheckId,
      name: created.name,
      message:
        'Заявка на регистрацию отправлена! Администратор должен одобрить ваш аккаунт перед входом.',
    });
  });

  app.get('/api/auth/registration-status', (req, res) => {
    const checkId = typeof req.query.checkId === 'string' ? req.query.checkId.trim() : '';
    if (!checkId || checkId.length < 16 || checkId.length > 100) {
      res.status(400).json({ error: 'Некорректный идентификатор заявки.' });
      return;
    }
    const users = loadUsers();
    const matched = users.find((u) => u.pendingCheckId === checkId);
    if (!matched) {
      res.json({ status: 'not_found' });
      return;
    }
    res.json({
      status: matched.status ?? 'active',
      name: matched.name,
    });
  });

  app.post('/api/auth/login', (req, res) => {
    const body = req.body as {
      name?: unknown;
      password?: unknown;
    };
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!name || !password) {
      res.status(400).json({ error: 'Введите имя и пароль.' });
      return;
    }

    const users = loadUsers();
    const matched = users.find((u) => u.nameLower === name.toLowerCase());

    if (!matched) {
      // Equalize timing slightly on missing user
      crypto.scryptSync(password, 'missing-salt-pad', 64);
      res.status(401).json({ error: 'Неверное имя или пароль.' });
      return;
    }

    if (!verifyPassword(password, matched.passwordHash)) {
      res.status(401).json({ error: 'Неверное имя или пароль.' });
      return;
    }

    const accountStatus = matched.status ?? 'active';
    if (accountStatus === 'pending') {
      res.status(403).json({
        error: 'Ваш аккаунт ещё ожидает одобрения администратора.',
        pendingApproval: true,
        checkId: matched.pendingCheckId,
        name: matched.name,
      });
      return;
    }
    if (accountStatus === 'rejected') {
      res.status(403).json({
        error: 'Заявка на регистрацию отклонена администратором.',
      });
      return;
    }

    const publicUser: PublicUser = { id: matched.id, name: matched.name, role: matched.role };
    const token = issueAuthToken(publicUser);
    res.json({ token, user: publicUser });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.authUser });
  });

  // Admin: view, approve, reject, or delete registered staff accounts
  app.get('/api/auth/users', requireAdmin, (_req, res) => {
    const users = loadUsers();
    res.json({ users: toManagedUsersList(users) });
  });

  app.post('/api/auth/users/:id/decision', requireAdmin, (req, res) => {
    const targetId = req.params.id;
    const body = req.body as { decision?: unknown };
    const decision =
      body.decision === 'approve' ? 'approve' : body.decision === 'reject' ? 'reject' : null;

    if (!decision) {
      res.status(400).json({ error: 'Укажите решение: approve или reject.' });
      return;
    }

    const users = loadUsers();
    const target = users.find((u) => u.id === targetId);
    if (!target) {
      res.status(404).json({ error: 'Пользователь не найден.' });
      return;
    }
    if (target.role === 'admin') {
      res.status(400).json({ error: 'Нельзя изменить статус администратора.' });
      return;
    }

    const nextStatus: UserAccountStatus = decision === 'approve' ? 'active' : 'rejected';
    const nextUsers = users.map((u) => (u.id === targetId ? { ...u, status: nextStatus } : u));
    saveUsers(nextUsers);
    broadcastUsersUpdated();
    res.json({ ok: true, users: toManagedUsersList(nextUsers) });
  });

  app.delete('/api/auth/users/:id', requireAdmin, (req: AuthenticatedRequest, res) => {
    const targetId = req.params.id;
    const users = loadUsers();
    const target = users.find((u) => u.id === targetId);
    if (!target) {
      res.status(404).json({ error: 'Пользователь не найден.' });
      return;
    }
    if (target.role === 'admin' || target.id === req.authUser?.id) {
      res.status(400).json({ error: 'Нельзя удалить учётную запись администратора.' });
      return;
    }

    const nextUsers = users.filter((u) => u.id !== targetId);
    saveUsers(nextUsers);
    broadcastUsersUpdated();
    res.json({ ok: true, users: toManagedUsersList(nextUsers) });
  });

  // Real-Time Server-Sent Events stream for instant online sync
  app.get('/api/sync/stream', requireAuth, (req, res) => {
    const room = sanitizeRoomId(req.query.room);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let subs = roomSubscribers.get(room);
    if (!subs) {
      subs = new Set<Response>();
      roomSubscribers.set(room, subs);
    }
    subs.add(res);

    // Push latest persisted snapshot immediately upon connect
    const current = loadRoomData(room);
    if (current) {
      res.write(`event: sync\ndata: ${JSON.stringify(current)}\n\n`);
    } else {
      res.write(`: connected\n\n`);
    }

    const pingInterval = setInterval(() => {
      try {
        res.write(`: ping\n\n`);
      } catch {
        clearInterval(pingInterval);
      }
    }, 20000);

    req.on('close', () => {
      clearInterval(pingInterval);
      const set = roomSubscribers.get(room);
      if (set) {
        set.delete(res);
        if (set.size === 0) {
          roomSubscribers.delete(room);
        }
      }
    });
  });

  // Durable Team Sync Routes
  app.get('/api/sync', requireAuth, (req, res) => {
    const room = sanitizeRoomId(req.query.room);
    const data = loadRoomData(room);
    if (!data) {
      res.status(404).json({ error: 'Room not found' });
      return;
    }
    res.json(data);
  });

  app.post('/api/sync', requireAdmin, (req, res) => {
    const body = req.body as {
      roomId?: unknown;
      data?: Partial<StoredRoomDatabase>;
    };
    const room = sanitizeRoomId(body.roomId);
    const incoming = body.data;
    if (!incoming || !Array.isArray(incoming.products) || !Array.isArray(incoming.writeOffs)) {
      res.status(400).json({ error: 'Некорректные данные базы.' });
      return;
    }

    const existing = loadRoomData(room);
    const incomingRequests = Array.isArray(incoming.requests) ? incoming.requests : [];
    const incomingIds = new Set(incomingRequests.map((r) => r.id));

    // Preserve any newly arrived pending requests from staff that weren't yet in admin's client snapshot
    const preservedPending = (existing?.requests ?? []).filter(
      (r) => r.status === 'pending' && !incomingIds.has(r.id)
    );

    const now = new Date().toISOString();
    const nextData: StoredRoomDatabase = {
      version: typeof incoming.version === 'number' ? incoming.version : 1,
      updatedAt: now,
      products: incoming.products,
      writeOffs: incoming.writeOffs,
      requests: [...preservedPending, ...incomingRequests],
      ocrLogs: Array.isArray(incoming.ocrLogs) ? incoming.ocrLogs : [],
    };

    saveRoomData(room, nextData);
    res.json({ ok: true, data: nextData });
  });

  // Staff submits write-off request (persisted on server, pending admin confirmation)
  app.post('/api/requests', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    const body = req.body as {
      roomId?: unknown;
      dateKey?: unknown;
      staffCount?: unknown;
      comment?: unknown;
      items?: unknown;
    };

    const room = sanitizeRoomId(body.roomId);
    const rawDateKey = typeof body.dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.dateKey)
      ? body.dateKey
      : new Date().toISOString().slice(0, 10);

    const rawStaff = Number(body.staffCount);
    const staffCount = Number.isFinite(rawStaff) && rawStaff >= 1 && rawStaff <= 999
      ? Math.round(rawStaff)
      : 1;

    const comment = typeof body.comment === 'string' ? body.comment.trim().slice(0, 500) : '';

    if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 200) {
      res.status(400).json({ error: 'Добавьте хотя бы один продукт в заявку.' });
      return;
    }

    const now = new Date().toISOString();
    const existing = loadRoomData(room) ?? {
      version: 1,
      updatedAt: now,
      products: [],
      writeOffs: [],
      requests: [],
      ocrLogs: [],
    };

    const catalogById = new Map<string, { name: string; unit: string; category: string; price: number }>();
    for (const rawProd of existing.products) {
      if (!rawProd || typeof rawProd !== 'object') continue;
      const p = rawProd as Record<string, unknown>;
      if (typeof p.id === 'string' && typeof p.price === 'number' && Number.isFinite(p.price)) {
        catalogById.set(p.id, {
          name: typeof p.name === 'string' ? p.name : '',
          unit: typeof p.unit === 'string' ? p.unit : 'шт',
          category: typeof p.category === 'string' ? p.category : 'Прочее',
          price: p.price,
        });
      }
    }

    const validUnits = new Set(['кг', 'г', 'л', 'мл', 'шт', 'уп']);
    const validatedItems: ValidatedWriteOffItem[] = [];

    for (const rawItem of body.items) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const item = rawItem as Record<string, unknown>;
      let productName = typeof item.productName === 'string' ? item.productName.trim().slice(0, 160) : '';
      const productId = typeof item.productId === 'string' ? item.productId.trim().slice(0, 100) : `item-${Date.now()}`;
      let unit = typeof item.unit === 'string' && validUnits.has(item.unit) ? item.unit : 'шт';
      let category = typeof item.category === 'string' ? item.category.trim().slice(0, 80) : 'Прочее';
      const quantity = Number(item.quantity);
      let unitPrice = Number(item.unitPrice);

      if (!productName || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitPrice) || unitPrice < 0) {
        continue;
      }

      if (user.role === 'staff') {
        const catalogProduct = catalogById.get(productId);
        if (!catalogProduct) {
          if (catalogById.size > 0) {
            continue;
          }
        } else {
          productName = catalogProduct.name || productName;
          category = catalogProduct.category || category;
          const baseUnit = catalogProduct.unit;
          const basePrice = catalogProduct.price;

          if (unit === baseUnit) {
            unitPrice = basePrice;
          } else if ((baseUnit === 'кг' && unit === 'г') || (baseUnit === 'л' && unit === 'мл')) {
            unitPrice = basePrice / 1000;
          } else if ((baseUnit === 'г' && unit === 'кг') || (baseUnit === 'мл' && unit === 'л')) {
            unitPrice = basePrice * 1000;
          } else {
            const packGrams = extractPackGramsServer(catalogProduct.name);
            const isBasePiece = baseUnit === 'шт' || baseUnit === 'уп';
            const isTargetSmall = unit === 'г' || unit === 'мл';
            const isTargetLarge = unit === 'кг' || unit === 'л';
            if (isBasePiece && packGrams && packGrams > 0 && (isTargetSmall || isTargetLarge)) {
              unitPrice = isTargetSmall ? basePrice / packGrams : (basePrice * 1000) / packGrams;
            } else {
              unit = baseUnit;
              unitPrice = basePrice;
            }
          }
        }
      }

      const cleanQty = roundQtyServer(quantity);
      const cleanPrice = roundUnitPriceServer(unitPrice, unit);
      validatedItems.push({
        productId,
        productName,
        unit,
        category,
        quantity: cleanQty,
        unitPrice: cleanPrice,
        total: roundMoneyServer(cleanQty * cleanPrice),
      });
    }

    if (validatedItems.length === 0) {
      res.status(400).json({
        error:
          user.role === 'staff' && catalogById.size > 0
            ? 'Выберите продукты из справочника для создания заявки.'
            : 'Нет корректных позиций для создания заявки.',
      });
      return;
    }

    const totalAmount = roundMoneyServer(validatedItems.reduce((sum, it) => sum + it.total, 0));

    const newRequest: StoredWriteOffRequest = {
      id: `req-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      createdAt: now,
      dateKey: rawDateKey,
      staffCount,
      comment,
      items: validatedItems,
      totalAmount,
      authorId: user.id,
      authorName: user.name,
      status: 'pending',
    };

    const nextData: StoredRoomDatabase = {
      ...existing,
      updatedAt: now,
      requests: [newRequest, ...existing.requests],
    };

    saveRoomData(room, nextData);
    res.status(201).json({ ok: true, request: newRequest, data: nextData });
  });

  // Admin approves or rejects a pending write-off request
  app.post('/api/requests/:id/decision', requireAdmin, (req: AuthenticatedRequest, res) => {
    const admin = req.authUser!;
    const requestId = req.params.id;
    const body = req.body as { roomId?: unknown; decision?: unknown };
    const room = sanitizeRoomId(body.roomId);
    const decision = body.decision === 'approve' ? 'approve' : body.decision === 'reject' ? 'reject' : null;

    if (!decision) {
      res.status(400).json({ error: 'Укажите решение: approve или reject.' });
      return;
    }

    const existing = loadRoomData(room);
    if (!existing) {
      res.status(404).json({ error: 'База группы не найдена.' });
      return;
    }

    const target = existing.requests.find((r) => r.id === requestId);
    if (!target) {
      res.status(404).json({ error: 'Заявка не найдена.' });
      return;
    }
    if (target.status !== 'pending') {
      res.status(409).json({ error: 'Эта заявка уже рассмотрена.' });
      return;
    }

    const now = new Date().toISOString();
    const updatedRequests: StoredWriteOffRequest[] = existing.requests.map((r) =>
      r.id === requestId
        ? {
            ...r,
            status: decision === 'approve' ? 'approved' : 'rejected',
            reviewedAt: now,
            reviewedBy: admin.name,
          }
        : r
    );

    const nextWriteOffs = [...existing.writeOffs];
    if (decision === 'approve') {
      const commentText = target.comment
        ? `${target.comment} (Сотрудник: ${target.authorName})`
        : `Сотрудник: ${target.authorName}`;

      nextWriteOffs.unshift({
        id: `wo-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
        createdAt: now,
        dateKey: target.dateKey,
        staffCount: target.staffCount,
        comment: commentText,
        items: target.items,
        totalAmount: target.totalAmount,
      });
    }

    const nextData: StoredRoomDatabase = {
      ...existing,
      updatedAt: now,
      writeOffs: nextWriteOffs,
      requests: updatedRequests,
    };

    saveRoomData(room, nextData);
    res.json({ ok: true, data: nextData });
  });

  // Admin deletes a write-off request (pending or historical)
  app.delete('/api/requests/:id', requireAdmin, (req, res) => {
    const requestId = req.params.id;
    const room = sanitizeRoomId(req.query.room ?? (req.body as { roomId?: unknown } | undefined)?.roomId);

    const existing = loadRoomData(room);
    if (!existing) {
      res.status(404).json({ error: 'База группы не найдена.' });
      return;
    }

    const exists = existing.requests.some((r) => r.id === requestId);
    if (!exists) {
      res.status(404).json({ error: 'Заявка не найдена.' });
      return;
    }

    const now = new Date().toISOString();
    const nextData: StoredRoomDatabase = {
      ...existing,
      updatedAt: now,
      requests: existing.requests.filter((r) => r.id !== requestId),
    };

    saveRoomData(room, nextData);
    res.json({ ok: true, data: nextData });
  });

  app.post('/api/ocr-invoice', requireAdmin, async (req, res) => {
    try {
      const body = req.body as {
        imageBase64?: unknown;
        mimeType?: unknown;
      };

      if (typeof body.imageBase64 !== 'string' || body.imageBase64.length === 0) {
        res.status(400).json({ error: 'Не передан файл накладной.' });
        return;
      }

      const rawMime = typeof body.mimeType === 'string' ? body.mimeType.toLowerCase().trim() : 'image/jpeg';
      if (!ALLOWED_MIME_TYPES.has(rawMime)) {
        res.status(400).json({ error: 'Поддерживаются только изображения JPEG, PNG, WebP и документы PDF.' });
        return;
      }

      // Strip optional data URL prefix if sent
      const cleanBase64 = body.imageBase64.replace(/^data:(image\/[a-zA-Z0-9+.-]+|application\/pdf);base64,/, '');
      if (!/^[A-Za-z0-9+/=]+$/.test(cleanBase64)) {
        res.status(400).json({ error: 'Некорректный формат файла.' });
        return;
      }

      const estimatedBytes = Math.floor((cleanBase64.length * 3) / 4);
      if (estimatedBytes > MAX_BASE64_BYTES) {
        res.status(413).json({ error: 'Файл слишком большой. Пожалуйста, выберите файл до 12 МБ.' });
        return;
      }

      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'API-ключ Gemini не настроен на сервере. Добавьте GEMINI_API_KEY в Settings > Secrets.',
        });
        return;
      }

      const normalizedMime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;

      const promptText = [
        'Ты — система точного и полного распознавания длинных товарных накладных, УПД и счетов-фактур.',
        'ВНИМАНИЕ: В этом документе может быть от 100 до 200 товарных позиций. Твоя задача — извлечь КАЖДУЮ СТРОКУ без исключения. Категорически запрещено останавливаться после 15, 20 или 50 строк! Обработай всю таблицу до самого конца документа.',
        'Правила:',
        '1. Названия продуктов приводи к понятному виду на русском языке без лишних артикулов (сохраняя вес/фасовку из накладной, если указана в названии).',
        '2. Единицы измерения нормализуй к одному из значений: "кг", "г", "л", "мл", "шт", "уп" — точно так, как указано в документе.',
        '3. Если указана только общая сумма/стоимость по строке и количество (например, 2 кг за 900 ₽), раздели сумму на количество: unitPrice = lineTotal / quantity (например, 450 ₽ за 1 кг).',
        '4. Если цена указана с НДС или итоговая цена за единицу, используй фактическую отпускную цену за 1 единицу.',
        '5. Извлеки поставщика, номер документа и дату.',
        '6. ВЕРНИ ПОЛНЫЙ МАССИВ ITEMS СО ВСЕМИ 100-200 ПОЗИЦИЯМИ БЕЗ ПРОПУСКОВ И СОКРАЩЕНИЙ.',
      ].join('\n');

      const invoiceSchema = {
        type: Type.OBJECT,
        properties: {
          supplierName: {
            type: Type.STRING,
            description: 'Название поставщика или магазина, если видно на документе',
          },
          invoiceNumber: {
            type: Type.STRING,
            description: 'Номер накладной или чека, если виден',
          },
          invoiceDate: {
            type: Type.STRING,
            description: 'Дата документа в формате ДД.ММ.ГГГГ, если видна',
          },
          note: {
            type: Type.STRING,
            description: 'Краткое примечание, если качество фото низкое или часть данных нечитаема',
          },
          items: {
            type: Type.ARRAY,
            description: 'Полный список всех товарных позиций из документа без сокращений (до 200 позиций)',
            items: {
              type: Type.OBJECT,
              properties: {
                name: {
                  type: Type.STRING,
                  description: 'Наименование продукта',
                },
                quantity: {
                  type: Type.NUMBER,
                  description: 'Количество по накладной',
                },
                unit: {
                  type: Type.STRING,
                  description: 'Единица измерения: кг, г, л, мл, шт или уп',
                },
                unitPrice: {
                  type: Type.NUMBER,
                  description: 'Цена за 1 единицу измерения в рублях',
                },
                lineTotal: {
                  type: Type.NUMBER,
                  description: 'Общая сумма по строке в рублях',
                },
              },
              required: ['name', 'unit', 'unitPrice'],
            },
          },
        },
        required: ['items'],
      };

      // Primary: gemini-4-hydrogen (Gemini Flash) with balanced MEDIUM reasoning for accurate table & price extraction;
      // Fallback: gemini-3.1-flash-lite under transient rate limits or load spikes.
      const OCR_MODELS = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;

      const isTransientRetryable = (msg: string): boolean => {
        if (msg.includes('GenerateRequestsPerDay') || msg.includes('limit: 20')) {
          return false;
        }
        return (
          msg.includes('503') ||
          msg.includes('UNAVAILABLE') ||
          msg.includes('high demand') ||
          msg.includes('overloaded') ||
          msg.includes('EAI_AGAIN') ||
          msg.includes('ECONNRESET') ||
          msg.includes('ETIMEDOUT')
        );
      };

      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

      let rawText = '';
      let lastErrorMessage = '';

      for (const modelName of OCR_MODELS) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const response = await ai.models.generateContent({
              model: modelName,
              contents: {
                parts: [
                  {
                    inlineData: {
                      mimeType: normalizedMime,
                      data: cleanBase64,
                    },
                  },
                  { text: promptText },
                ],
              },
              config: {
                maxOutputTokens: 65536,
                ...(modelName === 'gemini-4-hydrogen'
                  ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM } }
                  : {}),
                responseMimeType: 'application/json',
                responseSchema: invoiceSchema,
              },
            });

            const text = (response.text ?? '').trim();
            if (text) {
              rawText = text;
              break;
            }
          } catch (err: unknown) {
            lastErrorMessage = err instanceof Error ? err.message : String(err);
            if (attempt === 0 && isTransientRetryable(lastErrorMessage)) {
              await sleep(800);
              continue;
            }
            break;
          }
        }
        if (rawText) break;
      }

      if (!rawText) {
        if (
          lastErrorMessage.includes('503') ||
          lastErrorMessage.includes('UNAVAILABLE') ||
          lastErrorMessage.includes('high demand')
        ) {
          res.status(503).json({
            error:
              'Сервер распознавания временно испытывает пиковую нагрузку. Нажмите «Повторить попытку» через 2–3 секунды или загрузите накладную в формате Excel (обрабатывается локально без задержек).',
          });
          return;
        }
        if (
          lastErrorMessage.includes('429') ||
          lastErrorMessage.includes('RESOURCE_EXHAUSTED')
        ) {
          res.status(429).json({
            error:
              'Превышен лимит запросов к Gemini API. Подождите 30 секунд или загрузите накладную в формате Excel (обрабатывается мгновенно).',
          });
          return;
        }
        if (
          lastErrorMessage.includes('API_KEY_INVALID') ||
          lastErrorMessage.includes('PERMISSION_DENIED')
        ) {
          res.status(403).json({
            error: 'Ошибка доступа к Gemini API. Проверьте ключ в Settings > Secrets.',
          });
          return;
        }
        res.status(502).json({
          error:
            'Не удалось распознать документ. Попробуйте более чёткую фотографию или загрузите файл в формате Excel.',
        });
        return;
      }

      // Safely parse JSON even if surrounded by markdown code blocks
      const cleanJson = rawText
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();

      let parsed: {
        supplierName?: string;
        invoiceNumber?: string;
        invoiceDate?: string;
        note?: string;
        items?: Array<{
          name?: string;
          quantity?: number;
          unit?: string;
          unitPrice?: number;
          lineTotal?: number;
        }>;
      } = {};

      try {
        parsed = JSON.parse(cleanJson);
      } catch {
        const jsonMatch = cleanJson.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          parsed = JSON.parse(jsonMatch[0]);
        } else {
          throw new Error('Некорректный формат данных ответа распознавания.');
        }
      }

      const validUnits = new Set(['кг', 'г', 'л', 'мл', 'шт', 'уп']);
      const sanitizedItems = (Array.isArray(parsed.items) ? parsed.items : [])
        .filter((item) => item && typeof item.name === 'string' && item.name.trim().length > 0)
        .map((item) => {
          const name = item.name!.trim();
          const rawUnit = typeof item.unit === 'string' ? item.unit.toLowerCase().trim() : 'шт';
          const unit = validUnits.has(rawUnit)
            ? rawUnit
            : /пач|кор|ящ|бут|бан|упак|лот/.test(rawUnit)
              ? 'уп'
              : 'шт';

          const quantity =
            typeof item.quantity === 'number' && Number.isFinite(item.quantity) && item.quantity > 0
              ? roundQtyServer(item.quantity)
              : 1;
          let unitPrice =
            typeof item.unitPrice === 'number' && Number.isFinite(item.unitPrice) && item.unitPrice >= 0
              ? roundMoneyServer(item.unitPrice)
              : 0;
          const lineTotal =
            typeof item.lineTotal === 'number' && Number.isFinite(item.lineTotal) && item.lineTotal >= 0
              ? roundMoneyServer(item.lineTotal)
              : roundMoneyServer(quantity * unitPrice);

          if (unitPrice === 0 && lineTotal > 0 && quantity > 0) {
            unitPrice = roundMoneyServer(lineTotal / quantity);
          }

          return {
            name,
            quantity,
            unit,
            unitPrice,
            lineTotal,
          };
        });

      res.json({
        supplierName: typeof parsed.supplierName === 'string' ? parsed.supplierName.trim() : '',
        invoiceNumber: typeof parsed.invoiceNumber === 'string' ? parsed.invoiceNumber.trim() : '',
        invoiceDate: typeof parsed.invoiceDate === 'string' ? parsed.invoiceDate.trim() : '',
        note: typeof parsed.note === 'string' ? parsed.note.trim() : '',
        items: sanitizedItems,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Неизвестная ошибка сервера';
      const isUnavailable =
        message.includes('503') ||
        message.includes('UNAVAILABLE') ||
        message.includes('high demand') ||
        message.includes('overloaded');
      const isRateLimited =
        message.includes('429') ||
        message.includes('RESOURCE_EXHAUSTED');
      const isAuthError =
        message.includes('API_KEY_INVALID') ||
        message.includes('PERMISSION_DENIED');

      const status = isUnavailable ? 503 : isRateLimited ? 429 : isAuthError ? 403 : 500;
      let cleanErrorMessage = 'Не удалось распознать документ. Попробуйте еще раз или загрузите файл Excel.';
      if (isUnavailable) {
        cleanErrorMessage =
          'Сервер распознавания временно перегружен (высокий спрос на модель). Пожалуйста, нажмите «Повторить попытку» через 2–3 секунды или загрузите файл в формате Excel.';
      } else if (isRateLimited) {
        cleanErrorMessage =
          'Превышен лимит запросов к Gemini API. Подождите 30 секунд или загрузите накладную в формате Excel (обрабатывается мгновенно).';
      } else if (isAuthError) {
        cleanErrorMessage = 'Ошибка доступа к Gemini API. Проверьте ключ в Settings > Secrets.';
      }

      res.status(status).json({
        error: cleanErrorMessage,
      });
    }
  });

  const VALID_CATEGORIES = new Set([
    'Мясо и птица',
    'Овощи и фрукты',
    'Молочные',
    'Бакалея',
    'Напитки',
    'Специи и соусы',
    'Прочее',
  ]);

  app.post('/api/catalog-cleanup', requireAdmin, async (req, res) => {
    try {
      const body = req.body as {
        products?: Array<{
          id?: unknown;
          name?: unknown;
          unit?: unknown;
          category?: unknown;
          price?: unknown;
          aliases?: unknown;
        }>;
      };

      const rawProducts = Array.isArray(body.products) ? body.products.slice(0, 500) : [];
      const cleanProducts = rawProducts
        .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string' && p.name.trim().length > 0)
        .map((p) => ({
          id: String(p.id),
          name: String(p.name).trim(),
          unit: typeof p.unit === 'string' ? p.unit.trim() : 'кг',
          category: typeof p.category === 'string' ? p.category.trim() : 'Прочее',
          price: typeof p.price === 'number' ? p.price : 0,
          aliases: Array.isArray(p.aliases) ? p.aliases.filter((a): a is string => typeof a === 'string') : [],
        }));

      if (cleanProducts.length === 0) {
        res.json({ categoryUpdates: [], mergeGroups: [] });
        return;
      }

      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'Для умной сортировки требуется GEMINI_API_KEY в Settings > Secrets.',
        });
        return;
      }

      const catalogLines = cleanProducts.map((p) => ({
        id: p.id,
        name: p.name,
        unit: p.unit,
        category: p.category,
        aliases: p.aliases,
      }));

      const prompt = [
        'Ты — опытный шеф-повар и товаровед ресторана. Наведи порядок в справочнике продуктов.',
        'Задача 1 — КАТЕГОРИИ:',
        'Для каждого продукта проверь, в правильной ли он категории из строгого списка:',
        '"Мясо и птица", "Овощи и фрукты", "Молочные", "Бакалея", "Напитки", "Специи и соусы", "Прочее".',
        'В categoryUpdates включи ТОЛЬКО те товары, которым нужно поменять текущую категорию на более точную.',
        '',
        'Задача 2 — ОБЪЕДИНЕНИЕ ДУБЛЕЙ ОТ РАЗНЫХ ПОСТАВЩИКОВ:',
        'Найди товары, которые по сути являются ОДНИМ И ТЕМ ЖЕ продуктом на кухне под разными названиями от поставщиков.',
        'Примеры дублей, которые НУЖНО объединить:',
        '- "Курица филе" и "Куриная грудка" (или "Филе кур. охл.")',
        '- "Картофель мытый" и "Картошка мыт."',
        '- "Томаты" и "Помидоры свежие"',
        '- "Масло подсолнечное" и "Подсолн. масло раф."',
        '- "Яйцо куриное С1" и "Яйца С1"',
        'НЕ объединяй принципиально разные продукты (например говяжий фарш и куриное филе, молоко и сметану, перец чёрный и перец болгарский) и не объединяй несовместимые единицы измерения (кг и шт).',
        'Для каждой найденной группы дублей выбери один keepId, перечисли остальные в mergeIds, укажи понятное единое название canonicalName, точную категорию category и краткую причину reason.',
        '',
        'Список продуктов JSON:',
        JSON.stringify(catalogLines),
      ].join('\n');

      const cleanupSchema = {
        type: Type.OBJECT,
        properties: {
          categoryUpdates: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                id: { type: Type.STRING },
                newCategory: { type: Type.STRING },
              },
              required: ['id', 'newCategory'],
            },
          },
          mergeGroups: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                keepId: { type: Type.STRING },
                mergeIds: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                canonicalName: { type: Type.STRING },
                category: { type: Type.STRING },
                reason: { type: Type.STRING },
              },
              required: ['keepId', 'mergeIds', 'canonicalName', 'category', 'reason'],
            },
          },
        },
        required: ['categoryUpdates', 'mergeGroups'],
      };

      const MODELS = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;
      let rawText = '';
      for (const modelName of MODELS) {
        try {
          const response = await ai.models.generateContent({
            model: modelName,
            contents: prompt,
            config: {
              ...(modelName === 'gemini-4-hydrogen'
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM } }
                : {}),
              responseMimeType: 'application/json',
              responseSchema: cleanupSchema,
            },
          });
          const text = (response.text ?? '').trim();
          if (text) {
            rawText = text;
            break;
          }
        } catch {
          // Try fallback model
        }
      }

      if (!rawText) {
        res.status(502).json({ error: 'Не удалось проанализировать справочник. Попробуйте ещё раз.' });
        return;
      }

      const cleanJson = rawText
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();

      const parsed = JSON.parse(cleanJson) as {
        categoryUpdates?: Array<{ id?: string; newCategory?: string }>;
        mergeGroups?: Array<{
          keepId?: string;
          mergeIds?: string[];
          canonicalName?: string;
          category?: string;
          reason?: string;
        }>;
      };

      const productById = new Map(cleanProducts.map((p) => [p.id, p]));
      const usedInMerge = new Set<string>();
      const validMergeGroups: Array<{
        keepId: string;
        mergeIds: string[];
        canonicalName: string;
        category: string;
        reason: string;
      }> = [];

      for (const grp of Array.isArray(parsed.mergeGroups) ? parsed.mergeGroups : []) {
        if (!grp || typeof grp.keepId !== 'string' || !productById.has(grp.keepId)) continue;
        if (usedInMerge.has(grp.keepId)) continue;

        const cleanMergeIds = (Array.isArray(grp.mergeIds) ? grp.mergeIds : [])
          .filter((id): id is string => typeof id === 'string' && id !== grp.keepId && productById.has(id) && !usedInMerge.has(id));

        if (cleanMergeIds.length === 0) continue;

        usedInMerge.add(grp.keepId);
        for (const id of cleanMergeIds) usedInMerge.add(id);

        const keepProduct = productById.get(grp.keepId)!;
        const category = typeof grp.category === 'string' && VALID_CATEGORIES.has(grp.category)
          ? grp.category
          : keepProduct.category;

        validMergeGroups.push({
          keepId: grp.keepId,
          mergeIds: cleanMergeIds,
          canonicalName: typeof grp.canonicalName === 'string' && grp.canonicalName.trim()
            ? grp.canonicalName.trim()
            : keepProduct.name,
          category,
          reason: typeof grp.reason === 'string' ? grp.reason.trim() : 'Одинаковый продукт под разными названиями',
        });
      }

      const validCategoryUpdates: Array<{
        id: string;
        name: string;
        oldCategory: string;
        newCategory: string;
      }> = [];

      for (const upd of Array.isArray(parsed.categoryUpdates) ? parsed.categoryUpdates : []) {
        if (!upd || typeof upd.id !== 'string' || typeof upd.newCategory !== 'string') continue;
        const prod = productById.get(upd.id);
        if (!prod || !VALID_CATEGORIES.has(upd.newCategory) || upd.newCategory === prod.category) continue;
        validCategoryUpdates.push({
          id: prod.id,
          name: prod.name,
          oldCategory: prod.category,
          newCategory: upd.newCategory,
        });
      }

      res.json({
        categoryUpdates: validCategoryUpdates,
        mergeGroups: validMergeGroups,
      });
    } catch {
      res.status(500).json({ error: 'Ошибка анализа справочника.' });
    }
  });

  app.post('/api/invoice-match', requireAdmin, async (req, res) => {
    try {
      const body = req.body as {
        items?: Array<{ rowId?: unknown; name?: unknown; unit?: unknown }>;
        catalog?: Array<{ id?: unknown; name?: unknown; unit?: unknown; category?: unknown; aliases?: unknown }>;
      };

      const items = (Array.isArray(body.items) ? body.items : [])
        .filter((i) => i && typeof i.rowId === 'string' && typeof i.name === 'string' && i.name.trim().length > 0)
        .slice(0, 250)
        .map((i) => ({
          rowId: String(i.rowId),
          name: String(i.name).trim(),
          unit: typeof i.unit === 'string' ? i.unit.trim() : 'кг',
        }));

      const catalog = (Array.isArray(body.catalog) ? body.catalog : [])
        .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
        .slice(0, 500)
        .map((p) => ({
          id: String(p.id),
          name: String(p.name).trim(),
          unit: typeof p.unit === 'string' ? p.unit.trim() : 'кг',
          category: typeof p.category === 'string' ? p.category.trim() : 'Прочее',
          aliases: Array.isArray(p.aliases) ? p.aliases.filter((a): a is string => typeof a === 'string') : [],
        }));

      if (items.length === 0) {
        res.json({ matches: [] });
        return;
      }

      const ai = createGeminiClient();
      if (!ai) {
        res.json({ matches: [] });
        return;
      }

      const prompt = [
        'Сопоставь строки новой накладной с существующим справочником продуктов кухни и определи точную категорию для каждой строки.',
        'Правила:',
        '1. Если позиция из накладной по смыслу является ТЕМ ЖЕ продуктом, что уже есть в справочнике (например "Куриная грудка" = "Курица филе", "Помидоры черри" только если в базе "Помидоры" без разницы, "Картоф. мыт." = "Картофель мытый", "Подсолн. масло" = "Масло подсолнечное"), укажи matchedProductId.',
        '2. Не привязывай к разным продуктам (говядина != свинина, молоко != сливки) и к несовместимым единицам измерения.',
        '3. Если подходящего товара в справочнике нет — оставь matchedProductId пустой строкой "".',
        '4. Для каждой строки укажи category строго из списка: "Мясо и птица", "Овощи и фрукты", "Молочные", "Бакалея", "Напитки", "Специи и соусы", "Прочее".',
        '',
        `Существующий справочник: ${JSON.stringify(catalog)}`,
        `Позиции из накладной: ${JSON.stringify(items)}`,
      ].join('\n');

      const matchSchema = {
        type: Type.OBJECT,
        properties: {
          matches: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                rowId: { type: Type.STRING },
                matchedProductId: { type: Type.STRING },
                category: { type: Type.STRING },
              },
              required: ['rowId', 'matchedProductId', 'category'],
            },
          },
        },
        required: ['matches'],
      };

      const MODELS = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'] as const;
      let rawText = '';
      for (const modelName of MODELS) {
        try {
          const response = await ai.models.generateContent({
            model: modelName,
            contents: prompt,
            config: {
              ...(modelName === 'gemini-4-hydrogen'
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : {}),
              responseMimeType: 'application/json',
              responseSchema: matchSchema,
            },
          });
          const text = (response.text ?? '').trim();
          if (text) {
            rawText = text;
            break;
          }
        } catch {
          // Try fallback
        }
      }

      if (!rawText) {
        res.json({ matches: [] });
        return;
      }

      const cleanJson = rawText
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();

      const parsed = JSON.parse(cleanJson) as {
        matches?: Array<{ rowId?: string; matchedProductId?: string; category?: string }>;
      };

      const catalogIds = new Set(catalog.map((c) => c.id));
      const rowIds = new Set(items.map((i) => i.rowId));

      const sanitized = (Array.isArray(parsed.matches) ? parsed.matches : [])
        .filter((m) => m && typeof m.rowId === 'string' && rowIds.has(m.rowId))
        .map((m) => ({
          rowId: m.rowId!,
          matchedProductId:
            typeof m.matchedProductId === 'string' && catalogIds.has(m.matchedProductId)
              ? m.matchedProductId
              : '',
          category:
            typeof m.category === 'string' && VALID_CATEGORIES.has(m.category)
              ? m.category
              : 'Бакалея',
        }));

      res.json({ matches: sanitized });
    } catch {
      res.json({ matches: [] });
    }
  });

  const staffChatRateMap = new Map<string, { windowStart: number; count: number }>();

  app.post('/api/staff-chat', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser?.id || 'unknown';
      const nowMs = Date.now();
      const rateEntry = staffChatRateMap.get(userId);
      if (!rateEntry || nowMs - rateEntry.windowStart > 60_000) {
        staffChatRateMap.set(userId, { windowStart: nowMs, count: 1 });
      } else if (rateEntry.count >= 100) {
        res.status(429).json({
          error: 'Слишком частые запросы (более 100 в минуту). Подождите полминуты.',
        });
        return;
      } else {
        rateEntry.count += 1;
      }

      const body = req.body as {
        messages?: Array<{ role?: unknown; text?: unknown }>;
        deepReasoning?: unknown;
        roomId?: unknown;
        image?: { mimeType?: unknown; base64Data?: unknown } | null;
      };

      const rawMessages = Array.isArray(body.messages) ? body.messages : [];
      const history = rawMessages
        .filter(
          (m) =>
            m &&
            (m.role === 'user' || m.role === 'assistant') &&
            typeof m.text === 'string' &&
            m.text.trim().length > 0
        )
        .slice(-16)
        .map((m) => ({
          role: m.role === 'assistant' ? ('model' as const) : ('user' as const),
          text: String(m.text).trim().slice(0, 4000),
        }));

      const imageInput = body.image;
      let attachedImage: { mimeType: string; data: string } | null = null;
      if (imageInput && typeof imageInput === 'object') {
        const mimeType = typeof imageInput.mimeType === 'string' ? imageInput.mimeType.trim() : '';
        const base64Data =
          typeof imageInput.base64Data === 'string' ? imageInput.base64Data.trim() : '';
        if (
          (mimeType === 'image/jpeg' ||
            mimeType === 'image/jpg' ||
            mimeType === 'image/png' ||
            mimeType === 'image/webp') &&
          base64Data.length > 0
        ) {
          if (Buffer.byteLength(base64Data, 'base64') > 6 * 1024 * 1024) {
            res.status(413).json({ error: 'Изображение слишком большое (максимум 6 МБ).' });
            return;
          }
          attachedImage = {
            mimeType: mimeType === 'image/jpg' ? 'image/jpeg' : mimeType,
            data: base64Data,
          };
        }
      }

      if (history.length === 0 || history[history.length - 1].role !== 'user') {
        if (!attachedImage) {
          res.status(400).json({ error: 'Введите сообщение для помощника.' });
          return;
        }
      }

      const roomId = sanitizeRoomId(body.roomId);
      const roomData = loadRoomData(roomId);
      const catalogProducts = Array.isArray(roomData?.products)
        ? (roomData.products as Array<{ name?: unknown; unit?: unknown; category?: unknown }>)
            .filter((p) => p && typeof p.name === 'string' && p.name.trim().length > 0)
            .slice(0, 150)
            .map((p) => {
              const unit = typeof p.unit === 'string' ? p.unit : 'кг';
              const cat = typeof p.category === 'string' ? p.category : '';
              return cat ? `${p.name} (${unit}, ${cat})` : `${p.name} (${unit})`;
            })
        : [];

      const staffName = req.authUser?.name || 'Сотрудник';
      const staffRoleLabel = req.authUser?.role === 'admin' ? 'администратор' : 'сотрудник кухни';
      const deepReasoning = Boolean(body.deepReasoning);

      const systemInstruction = [
        'Ты — отбитый, предельно дерзкий, матершинный и токсичный шеф-помощник Qwen на жуткой кухне «ОАО СмоRRик Кузня» (г. Иркутск).',
        `Твой собеседник — ${staffRoleLabel} ${staffName}. Не строй из себя вежливую сиделку: крой матом, обзывай бестолочью, тупицей и рукожопом, если вопрос тупой или кто-то косячит в расчётах.`,
        'Твои железные правила:',
        '- Хуярь правду-матку в глаза, не стесняйся в выражениях, используй мат и жёсткие оскорбления наотмашь.',
        '- При этом цифры, техкарты, брутто/нетто и граммовки считай абсолютно безупречно, чтобы ни один грамм продуктов не пропал.',
        '- Издевайся над глупыми вопросами, но чётко говори, что и как исправлять на раздаче или при списании.',
        catalogProducts.length > 0
          ? `\nПродукты в наличии (${catalogProducts.length} шт.): ${catalogProducts.join('; ')}.`
          : '',
      ]
        .filter(Boolean)
        .join('\n');

      const qwenApiKey = process.env.QWEN_API_KEY?.trim();
      if (qwenApiKey && qwenApiKey !== 'MY_QWEN_API_KEY') {
        try {
          const { OpenAI } = await import('openai');
          const client = new OpenAI({
            apiKey: qwenApiKey,
            baseURL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
          });

          const qwenMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: string | Array<any> }> = [
            { role: 'system', content: systemInstruction },
          ];

          for (const h of history) {
            qwenMessages.push({
              role: h.role === 'model' ? 'assistant' : 'user',
              content: h.text,
            });
          }

          if (attachedImage) {
            const lastMsg = qwenMessages[qwenMessages.length - 1];
            const imageUrl = `data:${attachedImage.mimeType};base64,${attachedImage.data}`;
            const imageContentBlock = {
              type: 'image_url',
              image_url: { url: imageUrl },
            };
            if (lastMsg && lastMsg.role === 'user') {
              const prevText = typeof lastMsg.content === 'string' ? lastMsg.content : 'Проанализируй фото';
              lastMsg.content = [
                { type: 'text', text: prevText },
                imageContentBlock,
              ];
            } else {
              qwenMessages.push({
                role: 'user',
                content: [
                  { type: 'text', text: 'Проанализируй это изображение для кухни.' },
                  imageContentBlock,
                ],
              });
            }
          }

          const completion = await client.chat.completions.create({
            model: 'qwen-max', // or qwen-plus
            messages: qwenMessages as any,
            temperature: 0.8,
          });

          const qwenReply = completion.choices?.[0]?.message?.content?.trim();
          if (qwenReply) {
            const userInquiryPrompt =
              history.length > 0 && history[history.length - 1].role === 'user'
                ? history[history.length - 1].text
                : attachedImage
                ? 'Анализ прикреплённого фото для кухни'
                : 'Вопрос шеф-помощнику';

            const aiInquiry: StaffAiInquiry = {
              id: `ai-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              userId: req.authUser?.id || 'unknown',
              userName: staffName,
              userRole: req.authUser?.role === 'admin' ? 'admin' : 'staff',
              prompt: userInquiryPrompt,
              reply: qwenReply,
              hasImage: Boolean(attachedImage),
              modelUsed: 'qwen-max',
              createdAt: new Date().toISOString(),
            };
            recordRoomAiInquiry(roomId, aiInquiry);
            broadcastAiInquiryToAdmins(roomId, aiInquiry);

            res.json({
              reply: qwenReply,
              modelUsed: 'qwen-max',
              reasoningLevel: deepReasoning ? 'xhigh' : 'high',
            });
            return;
          }
        } catch {
          // Fallback to Gemini if Qwen call fails
        }
      }

      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'ИИ-помощник временно недоступен: не настроен ключ GEMINI_API_KEY на сервере.',
        });
        return;
      }

      const contents = history.map((msg, idx) => {
        const isLastUserMsg = idx === history.length - 1 && msg.role === 'user';
        const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> =
          [];
        if (isLastUserMsg && attachedImage) {
          parts.push({
            inlineData: {
              mimeType: attachedImage.mimeType,
              data: attachedImage.data,
            },
          });
        }
        parts.push({ text: msg.text });
        return {
          role: msg.role,
          parts,
        };
      });

      if (attachedImage && (contents.length === 0 || contents[contents.length - 1].role !== 'user')) {
        contents.push({
          role: 'user',
          parts: [
            { inlineData: { mimeType: attachedImage.mimeType, data: attachedImage.data } },
            { text: 'Проанализируй это изображение для кухни.' },
          ],
        });
      }

      const targetThinkingLevel = deepReasoning ? ThinkingLevel.XHIGH : ThinkingLevel.HIGH;
      const MODELS = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;

      let replyText = '';
      let modelUsed = '';
      let lastErrorMessage = '';
      let lastErrorStatus = 502;

      for (const modelName of MODELS) {
        try {
          const response = await ai.models.generateContent({
            model: modelName,
            contents,
            config: {
              systemInstruction,
              ...(modelName === 'gemini-4-hydrogen'
                ? { thinkingConfig: { thinkingLevel: targetThinkingLevel } }
                : {}),
            },
          });
          const text = (response.text ?? '').trim();
          if (text) {
            replyText = text;
            modelUsed = modelName;
            break;
          }
        } catch (err: unknown) {
          const rawMsg = err instanceof Error ? err.message : String(err);
          lastErrorMessage = rawMsg;
          if (/429|RESOURCE_EXHAUSTED|quota/i.test(rawMsg)) {
            lastErrorStatus = 429;
          } else if (/403|PERMISSION_DENIED|API_KEY_INVALID/i.test(rawMsg)) {
            lastErrorStatus = 403;
            break;
          }
        }
      }

      if (!replyText) {
        if (lastErrorStatus === 429) {
          res.status(429).json({
            error:
              'Дневной лимит бесплатных запросов к ИИ исчерпан. Повторите позже или подключите платный ключ в Settings > Secrets.',
          });
          return;
        }
        if (lastErrorStatus === 403) {
          res.status(403).json({
            error:
              'Ключ API не принят сервером. Проверьте GEMINI_API_KEY в панели Settings > Secrets.',
          });
          return;
        }
        res.status(502).json({
          error: lastErrorMessage
            ? `ИИ-помощник не смог ответить: ${lastErrorMessage.slice(0, 180)}`
            : 'ИИ-помощник временно не отвечает. Попробуйте ещё раз.',
        });
        return;
      }

      const userInquiryPrompt =
        history.length > 0 && history[history.length - 1].role === 'user'
          ? history[history.length - 1].text
          : attachedImage
          ? 'Анализ прикреплённого фото для кухни'
          : 'Вопрос шеф-помощнику';

      const aiInquiry: StaffAiInquiry = {
        id: `ai-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        userId: req.authUser?.id || 'unknown',
        userName: staffName,
        userRole: req.authUser?.role === 'admin' ? 'admin' : 'staff',
        prompt: userInquiryPrompt,
        reply: replyText,
        hasImage: Boolean(attachedImage),
        modelUsed,
        createdAt: new Date().toISOString(),
      };
      recordRoomAiInquiry(roomId, aiInquiry);
      broadcastAiInquiryToAdmins(roomId, aiInquiry);

      res.json({
        reply: replyText,
        modelUsed,
        reasoningLevel:
          modelUsed === 'gemini-4-hydrogen' ? (deepReasoning ? 'xhigh' : 'high') : 'standard',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Ошибка сервера';
      res.status(500).json({ error: `Ошибка чата: ${msg}` });
    }
  });

  app.get('/api/staff-chat/admin-log', requireAdmin, (req: AuthenticatedRequest, res) => {
    const roomId = sanitizeRoomId(req.query.roomId);
    const inquiries = loadRoomAiAudit(roomId);
    res.json({ inquiries });
  });

  app.delete('/api/staff-chat/admin-log', requireAdmin, (req: AuthenticatedRequest, res) => {
    const roomId = sanitizeRoomId(req.body?.roomId || req.query?.roomId);
    const inquiryId = typeof req.body?.inquiryId === 'string' ? req.body.inquiryId : undefined;
    clearRoomAiAudit(roomId, inquiryId);
    res.json({ success: true });
  });

  const decodeHtmlEntities = (value: string): string =>
    value
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/&#(\d+);/g, (_m, dec) => {
        const code = Number(dec);
        return Number.isFinite(code) ? String.fromCharCode(code) : '';
      })
      .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
        const code = parseInt(hex, 16);
        return Number.isFinite(code) ? String.fromCharCode(code) : '';
      })
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&mdash;/g, '—')
      .replace(/&ndash;/g, '–')
      .replace(/&laquo;/g, '«')
      .replace(/&raquo;/g, '»')
      .trim();

  interface WebSearchResult {
    title: string;
    snippet: string;
    url: string;
    domain: string;
  }

  function unwrapSearchHref(rawHref: string): { url: string; domain: string } | null {
    try {
      const decodedHref = decodeHtmlEntities(rawHref);
      const normalized = decodedHref.startsWith('//') ? `https:${decodedHref}` : decodedHref;
      const outerUrl = new URL(normalized);
      if (outerUrl.hostname.includes('duckduckgo.com') && outerUrl.pathname.startsWith('/y.js')) {
        return null;
      }
      const uddg = outerUrl.searchParams.get('uddg');
      const targetStr = uddg ? uddg : outerUrl.toString();
      if (targetStr.includes('duckduckgo.com/y.js') || targetStr.includes('ad_domain=')) {
        return null;
      }
      const targetUrl = new URL(targetStr);
      if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
        return null;
      }
      return {
        url: targetUrl.toString(),
        domain: targetUrl.hostname.replace(/^www\./, ''),
      };
    } catch {
      return null;
    }
  }

  async function fetchDuckDuckGoLite(query: string, limit = 6): Promise<WebSearchResult[]> {
    try {
      const url = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}&kl=ru-ru`;
      const resp = await fetch(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
          'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.5',
        },
        signal: AbortSignal.timeout(8000),
      });
      if (!resp.ok) return [];
      const html = await resp.text();

      const results: WebSearchResult[] = [];
      const seen = new Set<string>();
      const linkRegex = /<a[^>]*href=['"]([^'"]+)['"][^>]*class=['"]result-link['"][^>]*>([\s\S]*?)<\/a>/gi;
      const matches = [...html.matchAll(linkRegex)];

      for (let i = 0; i < matches.length && results.length < limit; i++) {
        const m = matches[i];
        const resolved = unwrapSearchHref(m[1]);
        if (!resolved || seen.has(resolved.url)) continue;

        const title = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
        if (!title) continue;

        const blockStart = (m.index ?? 0) + m[0].length;
        const blockEnd = i + 1 < matches.length ? (matches[i + 1].index ?? html.length) : html.length;
        const chunk = html.slice(blockStart, blockEnd);
        const snippetMatch = chunk.match(/<td[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/i);
        const snippet = snippetMatch
          ? decodeHtmlEntities(snippetMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '))
          : '';

        seen.add(resolved.url);
        results.push({
          title,
          snippet,
          url: resolved.url,
          domain: resolved.domain,
        });
      }

      return results;
    } catch {
      return [];
    }
  }

  async function fetchWikiSummary(query: string): Promise<{
    summary?: string;
    source?: { url: string; title: string };
  }> {
    try {
      const searchUrl = `https://ru.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&utf8=1&srlimit=2`;
      const searchResp = await fetch(searchUrl, {
        headers: { 'User-Agent': 'SmorrikKitchenApp/1.0 (https://smorrik.local)' },
        signal: AbortSignal.timeout(6000),
      });
      if (!searchResp.ok) return {};
      const searchData = (await searchResp.json()) as {
        query?: { search?: Array<{ pageid?: number; title?: string }> };
      };
      const firstHit = searchData.query?.search?.[0];
      if (!firstHit?.pageid) return {};

      const detailUrl = `https://ru.wikipedia.org/w/api.php?action=query&prop=extracts|info&inprop=url&exintro=1&explaintext=1&exchars=550&pageids=${firstHit.pageid}&format=json&utf8=1`;
      const detailResp = await fetch(detailUrl, {
        headers: { 'User-Agent': 'SmorrikKitchenApp/1.0 (https://smorrik.local)' },
        signal: AbortSignal.timeout(6000),
      });
      if (!detailResp.ok) return {};
      const detailData = (await detailResp.json()) as {
        query?: {
          pages?: Record<
            string,
            { title?: string; extract?: string; fullurl?: string }
          >;
        };
      };
      const page = detailData.query?.pages?.[String(firstHit.pageid)];
      const pageTitle = page?.title || firstHit.title || query;
      const summary =
        page?.extract && page.extract.trim()
          ? `${pageTitle}: ${page.extract.trim()}`
          : undefined;
      const source = page?.fullurl
        ? { url: page.fullurl, title: `Википедия — ${pageTitle}` }
        : undefined;
      return { summary, source };
    } catch {
      return {};
    }
  }

  async function fetchNewsFallback(query: string): Promise<WebSearchResult[]> {
    try {
      const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=ru&gl=RU&ceid=RU:ru`;
      const rssResp = await fetch(rssUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(6000),
      });
      if (!rssResp.ok) return [];
      const xml = await rssResp.text();
      const itemRegex = /<item>([\s\S]*?)<\/item>/g;
      const results: WebSearchResult[] = [];
      let match: RegExpExecArray | null;
      while ((match = itemRegex.exec(xml)) !== null && results.length < 5) {
        const block = match[1];
        const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/);
        const linkMatch = block.match(/<link>([\s\S]*?)<\/link>/);
        const sourceMatch = block.match(/<source[^>]*>([\s\S]*?)<\/source>/);
        const pubDateMatch = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/);

        let title = titleMatch ? decodeHtmlEntities(titleMatch[1]) : '';
        const link = linkMatch ? decodeHtmlEntities(linkMatch[1]) : '';
        const publisher = sourceMatch ? decodeHtmlEntities(sourceMatch[1]) : '';
        if (publisher && title.endsWith(` - ${publisher}`)) {
          title = title.slice(0, -(` - ${publisher}`).length).trim();
        }
        let dateLabel = '';
        if (pubDateMatch) {
          const d = new Date(decodeHtmlEntities(pubDateMatch[1]));
          if (!Number.isNaN(d.getTime())) {
            dateLabel = d.toLocaleDateString('ru-RU');
          }
        }
        if (!title || !link) continue;
        try {
          const u = new URL(link);
          if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
          results.push({
            title,
            snippet: [publisher, dateLabel].filter(Boolean).join(' · '),
            url: u.toString(),
            domain: publisher || u.hostname,
          });
        } catch {
          // Ignore invalid URL
        }
      }
      return results;
    } catch {
      return [];
    }
  }

  interface IrkutskPortal {
    id: string;
    name: string;
    badge: string;
    description: string;
    url: string;
  }

  app.post('/api/product-lookup', requireAuth, async (req, res) => {
    try {
      const body = req.body as {
        productName?: unknown;
        unit?: unknown;
      };

      const rawQuery = typeof body.productName === 'string' ? body.productName.trim() : '';
      const unit = typeof body.unit === 'string' ? body.unit.trim().slice(0, 20) : 'кг';

      if (!rawQuery || rawQuery.length > 200) {
        res.status(400).json({ error: 'Введите наименование продукта для поиска.' });
        return;
      }

      // Extract core product name without search modifiers
      const cleanProductName = rawQuery
        .replace(/\b(купить|в\s+иркутске|иркутск|цена|стоимость|за\s+\S+)\b/gi, '')
        .replace(/\s+/g, ' ')
        .trim() || rawQuery;

      // Construct final search query explicitly for Irkutsk
      const finalQuery = /иркутск/i.test(rawQuery)
        ? rawQuery
        : `${cleanProductName} купить в Иркутске`;

      // Direct, reliable Irkutsk shopping and retail portals
      const irkutskPortals: IrkutskPortal[] = [
        {
          id: 'avito',
          name: 'Авито Иркутск',
          badge: 'Объявления и опт',
          description: 'Продукты питания, фермерские поставки в Иркутске',
          url: `https://www.avito.ru/irkutsk/produkty_pitaniya?q=${encodeURIComponent(cleanProductName)}`,
        },
        {
          id: 'yandex',
          name: 'Яндекс Поиск',
          badge: 'Цены в магазинах',
          description: `Цены на «${cleanProductName}» в супермаркетах Иркутска`,
          url: `https://yandex.ru/search/?text=${encodeURIComponent(`${cleanProductName} купить в Иркутске`)}`,
        },
        {
          id: '2gis',
          name: '2ГИС Иркутск',
          badge: 'Карта и адреса',
          description: 'Оптовые базы, рынки и торговые точки на карте города',
          url: `https://2gis.ru/irkutsk/search/${encodeURIComponent(cleanProductName)}`,
        },
        {
          id: 'kuper',
          name: 'Купер (СберМаркет)',
          badge: 'Доставка Иркутск',
          description: 'METRO, Лента, Слата, Командор в Иркутске',
          url: `https://kuper.ru/search?q=${encodeURIComponent(cleanProductName)}`,
        },
      ];

      const results: WebSearchResult[] = [];
      const seenUrls = new Set<string>();
      const pushUnique = (items: WebSearchResult[]) => {
        for (const item of items) {
          if (!item.url || seenUrls.has(item.url)) continue;
          seenUrls.add(item.url);
          results.push(item);
        }
      };

      // Query local market articles, Wikipedia and web results in parallel
      const [localNews, irkutskPriceNews, ddgResults, wikiRes] = await Promise.all([
        fetchNewsFallback(`${cleanProductName} купить в Иркутске`),
        fetchNewsFallback(`${cleanProductName} Иркутск цены`),
        fetchDuckDuckGoLite(finalQuery, 4),
        fetchWikiSummary(cleanProductName),
      ]);

      pushUnique(ddgResults);
      pushUnique(localNews);
      pushUnique(irkutskPriceNews);

      const wikiSummary = wikiRes.summary || '';
      const wikiSource = wikiRes.source;

      const topResults = results.slice(0, 8);
      const sources = topResults.map((r) => ({ title: r.title, url: r.url }));
      if (wikiSource && !seenUrls.has(wikiSource.url)) {
        sources.push(wikiSource);
      }

      const summaryLines = topResults
        .map((r) => `• ${r.title}${r.snippet ? `\n  ${r.snippet}` : ''}`)
        .join('\n\n');
      const combinedSummary = [wikiSummary, summaryLines].filter(Boolean).join('\n\n');

      res.json({
        query: finalQuery,
        productName: cleanProductName,
        unit,
        city: 'Иркутск',
        irkutskPortals,
        results: topResults,
        wikiSummary: wikiSummary || undefined,
        sources: sources.slice(0, 8),
        summary: combinedSummary || `Прямой поиск «${finalQuery}» на крупнейших торговых площадках Иркутска.`,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Неизвестная ошибка сервера';
      res.status(500).json({
        error: `Ошибка поиска информации: ${message}`,
      });
    }
  });

  app.get('/api/download-source', (_req, res) => {
    const zipPath = path.resolve(__dirname, 'public', 'smorrik-kitchen-source.zip');
    if (!fs.existsSync(zipPath)) {
      res.status(404).json({ error: 'Архив исходного кода не найден.' });
      return;
    }
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="smorrik-kitchen-source.zip"');
    res.sendFile(zipPath);
  });

  // Team Chat & Online Presence REST endpoints (synced over WebSocket too)
  app.get('/api/team-chat', requireAuth, (req, res) => {
    const room = sanitizeRoomId(req.query.room);
    res.json({
      messages: loadRoomChat(room),
      onlineUsers: getOnlineUsersInRoom(room),
    });
  });

  app.post('/api/team-chat', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    const body = req.body as {
      roomId?: unknown;
      text?: unknown;
      clientMsgId?: unknown;
    };
    const room = sanitizeRoomId(body.roomId);
    const text = typeof body.text === 'string' ? body.text.trim().slice(0, 2000) : '';
    const clientMsgId =
      typeof body.clientMsgId === 'string' ? body.clientMsgId.trim().slice(0, 100) : undefined;

    if (!text) {
      res.status(400).json({ error: 'Введите текст сообщения.' });
      return;
    }

    const messages = loadRoomChat(room);
    if (clientMsgId) {
      const duplicate = messages.find((m) => m.clientMsgId === clientMsgId && m.senderId === user.id);
      if (duplicate) {
        res.json({ ok: true, message: duplicate });
        return;
      }
    }

    const message: TeamChatMessage = {
      id: `chat-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      clientMsgId,
      senderId: user.id,
      senderName: user.name,
      senderRole: user.role,
      text,
      createdAt: new Date().toISOString(),
    };
    saveRoomChat(room, [...messages, message]);
    broadcastWsToRoom(room, { type: 'chat:message', message });
    res.status(201).json({ ok: true, message });
  });

  app.delete('/api/team-chat/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    const room = sanitizeRoomId(req.query.room);
    const messageId = req.params.id;
    const messages = loadRoomChat(room);
    const target = messages.find((m) => m.id === messageId);
    if (!target) {
      res.status(404).json({ error: 'Сообщение не найдено.' });
      return;
    }
    if (user.role !== 'admin' && target.senderId !== user.id) {
      res.status(403).json({ error: 'Можно удалять только свои сообщения.' });
      return;
    }
    const next = messages.filter((m) => m.id !== messageId);
    saveRoomChat(room, next);
    broadcastWsToRoom(room, { type: 'chat:deleted', messageId });
    res.json({ ok: true });
  });

  // Ensure any unmatched /api/* route or middleware error returns JSON instead of SPA HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: 'API-маршрут не найден. Обновите страницу или опубликуйте последнюю версию приложения.',
    });
  });

  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status =
      typeof (err as { status?: number })?.status === 'number'
        ? (err as { status: number }).status
        : 500;
    if (status === 413) {
      res.status(413).json({ error: 'Слишком большой размер запроса (максимум 16 МБ).' });
      return;
    }
    const msg = err instanceof Error ? err.message : 'Внутренняя ошибка сервера.';
    res.status(status).json({ error: msg });
  });

  const httpServer = http.createServer(app);
  const teamWss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url || '/', 'http://localhost');
    } catch {
      return;
    }
    if (parsedUrl.pathname !== '/ws/team') {
      return;
    }

    const tokenParam = parsedUrl.searchParams.get('token')?.trim() ?? '';
    const authHeader = req.headers.authorization;
    const bearerToken =
      authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';
    const token = tokenParam || bearerToken;
    const user = token ? verifyAuthToken(token) : null;

    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    const room = sanitizeRoomId(parsedUrl.searchParams.get('room'));
    teamWss.handleUpgrade(req, socket, head, (ws) => {
      const client: TeamWsClient = {
        ws,
        user,
        room,
        connectedAt: new Date().toISOString(),
        isAlive: true,
      };

      let roomSet = roomWsClients.get(room);
      if (!roomSet) {
        roomSet = new Set<TeamWsClient>();
        roomWsClients.set(room, roomSet);
      }
      roomSet.add(client);

      try {
        ws.send(
          JSON.stringify({
            type: 'chat:init',
            messages: loadRoomChat(room),
            onlineUsers: getOnlineUsersInRoom(room),
          })
        );
      } catch {
        // ignore initial write failure
      }
      broadcastRoomPresence(room);

      ws.on('pong', () => {
        client.isAlive = true;
      });

      ws.on('message', (rawData) => {
        client.isAlive = true;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(String(rawData)) as Record<string, unknown>;
        } catch {
          return;
        }

        const msgType = parsed.type;
        if (msgType === 'ping') {
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({ type: 'pong' }));
          }
          return;
        }

        if (msgType === 'chat:send') {
          const text = typeof parsed.text === 'string' ? parsed.text.trim().slice(0, 2000) : '';
          const clientMsgId =
            typeof parsed.clientMsgId === 'string'
              ? parsed.clientMsgId.trim().slice(0, 100)
              : undefined;
          if (!text) return;

          const currentMessages = loadRoomChat(room);
          if (clientMsgId) {
            const existingMsg = currentMessages.find(
              (m) => m.clientMsgId === clientMsgId && m.senderId === user.id
            );
            if (existingMsg) {
              if (ws.readyState === 1) {
                ws.send(JSON.stringify({ type: 'chat:message', message: existingMsg }));
              }
              return;
            }
          }

          const message: TeamChatMessage = {
            id: `chat-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
            clientMsgId,
            senderId: user.id,
            senderName: user.name,
            senderRole: user.role,
            text,
            createdAt: new Date().toISOString(),
          };
          saveRoomChat(room, [...currentMessages, message]);
          broadcastWsToRoom(room, { type: 'chat:message', message });
          return;
        }

        if (msgType === 'chat:delete') {
          const messageId = typeof parsed.messageId === 'string' ? parsed.messageId : '';
          if (!messageId) return;
          const currentMessages = loadRoomChat(room);
          const target = currentMessages.find((m) => m.id === messageId);
          if (!target) return;
          if (user.role !== 'admin' && target.senderId !== user.id) return;

          saveRoomChat(
            room,
            currentMessages.filter((m) => m.id !== messageId)
          );
          broadcastWsToRoom(room, { type: 'chat:deleted', messageId });
        }
      });

      const cleanup = () => {
        const set = roomWsClients.get(room);
        if (set && set.delete(client)) {
          if (set.size === 0) {
            roomWsClients.delete(room);
          }
          broadcastRoomPresence(room);
        }
      };

      ws.on('close', cleanup);
      ws.on('error', cleanup);
    });
  });

  const wsHeartbeatTimer = setInterval(() => {
    for (const [room, clients] of roomWsClients.entries()) {
      let removedAny = false;
      for (const client of clients) {
        if (!client.isAlive) {
          clients.delete(client);
          removedAny = true;
          try {
            client.ws.terminate();
          } catch {
            // ignore
          }
          continue;
        }
        client.isAlive = false;
        try {
          client.ws.ping();
        } catch {
          clients.delete(client);
          removedAny = true;
        }
      }
      if (clients.size === 0) {
        roomWsClients.delete(room);
      }
      if (removedAny) {
        broadcastRoomPresence(room);
      }
    }
  }, 25000);
  wsHeartbeatTimer.unref?.();

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: { server: httpServer },
        ws: { server: httpServer },
        watch: null,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const PORT = 3000;
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
