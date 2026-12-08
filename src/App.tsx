import { useEffect, useRef, useState } from 'react';
import { BarChart3, BookOpen, CheckSquare, ClipboardList, Loader2, LogOut, ScanLine } from 'lucide-react';
import { AuthModal } from './components/AuthModal';
import { CatalogView } from './components/CatalogView';
import { OcrInvoiceView } from './components/OcrInvoiceView';
import { OfflineBanner } from './components/OfflineBanner';
import { ReportsView } from './components/ReportsView';
import { RequestsAdminView } from './components/RequestsAdminView';
import { StaffChatWidget } from './components/StaffChatWidget';
import { type DraftLine, WriteOffView } from './components/WriteOffView';
import { createInitialDatabase, loadDatabase, saveDatabase } from './lib/storage';
import {
  clearAuthSession,
  decideUserRegistration,
  decideWriteOffRequest,
  DEFAULT_ROOM,
  deleteManagedUser,
  deleteWriteOffRequest,
  fetchCloudDatabase,
  fetchManagedUsers,
  getSavedAuthSession,
  getSyncRoomId,
  type ManagedUser,
  type OnlineUserPresence,
  pushCloudDatabase,
  resetSyncRoomId,
  saveAuthSession,
  setSyncRoomId,
  submitWriteOffRequest,
  subscribeToCloudRoom,
  verifyCurrentSession,
} from './lib/teamSync';
import { getTodayDateKey, roundUnitPrice } from './lib/utils';
import type {
  AppDatabase,
  CatalogCleanupPlan,
  CategoryType,
  Product,
  TabId,
  UnitType,
  User,
  WriteOff,
  WriteOffItem,
} from './types';

const BASE_NAV_ITEMS: Array<{ id: TabId | 'requests'; label: string; shortLabel: string; icon: typeof ClipboardList }> = [
  { id: 'writeoff', label: 'Списание', shortLabel: 'Списание', icon: ClipboardList },
  { id: 'requests', label: 'Заявки', shortLabel: 'Заявки', icon: CheckSquare },
  { id: 'ocr', label: 'Накладная', shortLabel: 'Накладная', icon: ScanLine },
  { id: 'catalog', label: 'Справочник', shortLabel: 'Справочник', icon: BookOpen },
  { id: 'reports', label: 'Отчёт', shortLabel: 'Отчёт', icon: BarChart3 },
];

const MOBILE_GRID_COLS: Record<number, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-4',
  5: 'grid-cols-5',
};

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId | 'requests'>('writeoff');
  const [database, setDatabase] = useState<AppDatabase | null>(null);
  const [draftLines, setDraftLines] = useState<DraftLine[]>([]);
  const [currentUser, setCurrentUser] = useState<User | null>(
    () => getSavedAuthSession()?.user ?? null
  );
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [managedUsers, setManagedUsers] = useState<ManagedUser[]>([]);
  const [chatOpen, setChatOpen] = useState(false);
  const [onlineUsers, setOnlineUsers] = useState<OnlineUserPresence[]>([]);
  const [chatUnreadCount, setChatUnreadCount] = useState(0);
  const databaseRef = useRef<AppDatabase | null>(null);
  const syncQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingMutationCountRef = useRef(0);

  const setSyncedDatabase = (next: AppDatabase | null) => {
    databaseRef.current = next;
    setDatabase(next);
  };

  const handleAuthExpired = (reason?: string) => {
    clearAuthSession();
    setCurrentUser(null);
    setManagedUsers([]);
    setOnlineUsers([]);
    setChatUnreadCount(0);
    setChatOpen(false);
    setSyncedDatabase(null);
    setDraftLines([]);
    setActiveTab('writeoff');
    if (reason) {
      setSessionNotice(reason);
    }
  };

  // Capture invite room parameter from URL on initial mount & validate remembered session
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const groupParam = params.get('group');
    if (groupParam) {
      setSyncRoomId(groupParam);
    }

    const saved = getSavedAuthSession();
    if (!saved) return;

    let active = true;
    void verifyCurrentSession().then((res) => {
      if (!active) return;
      if (res.status === 'invalid') {
        handleAuthExpired('Сессия истекла или сервер был обновлён. Войдите снова.');
      } else if (res.status === 'valid' && res.user) {
        saveAuthSession(saved.token, res.user, true);
        setCurrentUser(res.user);
      }
    });

    return () => {
      active = false;
    };
  }, []);

  // Load local + cloud database once user signs in, subscribe via SSE, and sync on focus/reconnect
  useEffect(() => {
    if (!currentUser) return;
    let active = true;
    const roomId = getSyncRoomId();

    const onSessionExpired = () => {
      if (!active) return;
      handleAuthExpired('Сессия истекла. Войдите снова.');
    };

    const getRequestsSignature = (reqs?: AppDatabase['requests']) =>
      (reqs ?? []).map((r) => `${r.id}:${r.status}`).join('|');

    const applyRemoteIfFresh = (remote: AppDatabase) => {
      if (!active || pendingMutationCountRef.current > 0) return;
      const prev = databaseRef.current;
      // Preserve local products if remote room was initialized only from a staff request before admin synced
      const merged: AppDatabase =
        remote.products.length === 0 && prev && prev.products.length > 0
          ? {
              ...remote,
              products: prev.products,
              writeOffs: remote.writeOffs.length > 0 ? remote.writeOffs : prev.writeOffs,
              ocrLogs: remote.ocrLogs.length > 0 ? remote.ocrLogs : prev.ocrLogs,
            }
          : remote;

      if (
        prev &&
        prev.updatedAt &&
        merged.updatedAt &&
        prev.updatedAt === merged.updatedAt &&
        prev.products.length === merged.products.length &&
        prev.writeOffs.length === merged.writeOffs.length &&
        getRequestsSignature(prev.requests) === getRequestsSignature(merged.requests)
      ) {
        return;
      }

      setSyncedDatabase(merged);
      void saveDatabase(merged);
    };

    const loadUsersList = async () => {
      if (!active || currentUser.role !== 'admin') return;
      const list = await fetchManagedUsers(onSessionExpired);
      if (active) {
        setManagedUsers(list);
      }
    };

    const syncNow = async () => {
      if (!active || pendingMutationCountRef.current > 0) return;
      const remote = await fetchCloudDatabase(roomId, onSessionExpired);
      if (remote && Array.isArray(remote.products)) {
        applyRemoteIfFresh(remote);
      }
      if (currentUser.role === 'admin') {
        void loadUsersList();
      }
    };

    const syncInitial = async () => {
      if (currentUser.role === 'admin') {
        void loadUsersList();
      }

      const localDb = await loadDatabase();
      if (!active) return;

      const remote = await fetchCloudDatabase(roomId, onSessionExpired);
      if (!active) return;

      if (remote && Array.isArray(remote.products)) {
        const merged: AppDatabase =
          remote.products.length === 0 && localDb.products.length > 0
            ? {
                ...remote,
                products: localDb.products,
                writeOffs: remote.writeOffs.length > 0 ? remote.writeOffs : localDb.writeOffs,
                ocrLogs: remote.ocrLogs.length > 0 ? remote.ocrLogs : localDb.ocrLogs,
              }
            : remote;
        setSyncedDatabase(merged);
        await saveDatabase(merged);
        if (remote.products.length === 0 && localDb.products.length > 0 && currentUser.role === 'admin') {
          await pushCloudDatabase(roomId, merged);
        }
        return;
      }

      // If cloud room is empty and user is admin, bootstrap cloud with local DB
      setSyncedDatabase(localDb);
      if (currentUser.role === 'admin') {
        await pushCloudDatabase(roomId, localDb);
      }
    };

    void syncInitial();

    // Instant real-time SSE stream for automatic updates across devices
    const unsubscribeSse = subscribeToCloudRoom(
      roomId,
      applyRemoteIfFresh,
      () => {
        void loadUsersList();
      },
      onSessionExpired
    );

    // Refresh immediately when returning to tab/app (important on iOS Safari/PWA) or reconnecting
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        void syncNow();
      }
    };
    const handleOnline = () => {
      void syncNow();
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('online', handleOnline);

    // Responsive fallback poll every 5s so staff requests & approvals arrive promptly even if SSE is buffered
    const interval = setInterval(() => {
      void syncNow();
    }, 5000);

    return () => {
      active = false;
      unsubscribeSse();
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('online', handleOnline);
      clearInterval(interval);
    };
  }, [currentUser]);

  const refreshCloudAndUsersNow = async () => {
    if (!currentUser) return;
    const roomId = getSyncRoomId();
    const remote = await fetchCloudDatabase(roomId, () =>
      handleAuthExpired('Сессия истекла. Войдите снова.')
    );
    if (remote && Array.isArray(remote.products)) {
      const prev = databaseRef.current;
      const merged: AppDatabase =
        remote.products.length === 0 && prev && prev.products.length > 0
          ? {
              ...remote,
              products: prev.products,
              writeOffs: remote.writeOffs.length > 0 ? remote.writeOffs : prev.writeOffs,
              ocrLogs: remote.ocrLogs.length > 0 ? remote.ocrLogs : prev.ocrLogs,
            }
          : remote;
      setSyncedDatabase(merged);
      void saveDatabase(merged);
    }
    if (currentUser.role === 'admin') {
      const list = await fetchManagedUsers(() =>
        handleAuthExpired('Сессия истекла. Войдите снова.')
      );
      setManagedUsers(list);
    }
  };

  useEffect(() => {
    if (currentUser && activeTab === 'requests') {
      void refreshCloudAndUsersNow();
    }
  }, [activeTab, currentUser]);

  const persist = (updater: (prev: AppDatabase) => AppDatabase) => {
    const current = databaseRef.current;
    if (!current) return;
    const next: AppDatabase = {
      ...updater(current),
      updatedAt: new Date().toISOString(),
    };
    setSyncedDatabase(next);

    pendingMutationCountRef.current += 1;
    const roomId = getSyncRoomId();
    syncQueueRef.current = syncQueueRef.current
      .then(async () => {
        await saveDatabase(next);
        await pushCloudDatabase(roomId, next);
      })
      .finally(() => {
        pendingMutationCountRef.current = Math.max(0, pendingMutationCountRef.current - 1);
      });
  };

  const handleAddProduct = (item: {
    name: string;
    aliases?: string[];
    unit: UnitType;
    category: CategoryType;
    price: number;
    supplier?: string;
  }): Product => {
    const now = new Date().toISOString();
    const cleanPrice = roundUnitPrice(item.price, item.unit);
    const created: Product = {
      id: `prod-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: item.name,
      aliases: item.aliases && item.aliases.length > 0 ? item.aliases : undefined,
      unit: item.unit,
      category: item.category,
      price: cleanPrice,
      updatedAt: now,
      lastSupplier: item.supplier,
      priceHistory: [{ price: cleanPrice, date: now, source: 'manual', supplier: item.supplier }],
    };

    persist((prev) => ({
      ...prev,
      products: [created, ...prev.products],
    }));
    return created;
  };

  const handleUpdateProduct = (
    id: string,
    patch: {
      name: string;
      aliases?: string[];
      unit: UnitType;
      category: CategoryType;
      price: number;
      supplier?: string;
    }
  ) => {
    const now = new Date().toISOString();
    const cleanPrice = roundUnitPrice(patch.price, patch.unit);
    persist((prev) => ({
      ...prev,
      products: prev.products.map((p) => {
        if (p.id !== id) return p;
        const priceChanged = p.price !== cleanPrice;
        return {
          ...p,
          name: patch.name,
          aliases: patch.aliases && patch.aliases.length > 0 ? patch.aliases : undefined,
          unit: patch.unit,
          category: patch.category,
          price: cleanPrice,
          updatedAt: now,
          lastSupplier: patch.supplier ?? p.lastSupplier,
          priceHistory: priceChanged
            ? [...p.priceHistory, { price: cleanPrice, date: now, source: 'manual', supplier: patch.supplier }]
            : p.priceHistory,
        };
      }),
    }));

    setDraftLines((prev) =>
      prev.map((line) =>
        line.productId === id
          ? {
              ...line,
              productName: patch.name,
              unit: patch.unit,
              category: patch.category,
              unitPrice: cleanPrice,
            }
          : line
      )
    );
  };

  const handleDeleteProduct = (id: string) => {
    persist((prev) => ({
      ...prev,
      products: prev.products.filter((p) => p.id !== id),
    }));
  };

  const handleApplyCatalogCleanup = (plan: CatalogCleanupPlan) => {
    if (!databaseRef.current) return;
    const now = new Date().toISOString();
    const removedIds = new Set<string>();
    const keptIdsUpdatedByMerge = new Set<string>();
    const redirectMap = new Map<
      string,
      { keepId: string; productName: string; unit: UnitType; category: CategoryType; unitPrice: number }
    >();
    const categoryPatchMap = new Map<string, CategoryType>();
    for (const u of plan.categoryUpdates) {
      categoryPatchMap.set(u.id, u.newCategory);
    }

    persist((prev) => {
      const productById = new Map<string, Product>(prev.products.map((p) => [p.id, p]));
      const mergedKeepMap = new Map<string, Product>();

      for (const group of plan.mergeGroups) {
        if (removedIds.has(group.keepId)) continue;
        const keepProduct = productById.get(group.keepId);
        if (!keepProduct) continue;

        const mergeProducts = group.mergeIds
          .filter((mid) => mid !== group.keepId && !removedIds.has(mid))
          .map((mid) => productById.get(mid))
          .filter((p): p is Product => Boolean(p));

        if (mergeProducts.length === 0) continue;

        const canonicalName = group.canonicalName.trim() || keepProduct.name;
        const canonicalLower = canonicalName.toLowerCase();

        const aliasMap = new Map<string, string>();
        const addAliasCandidate = (raw: string) => {
          const clean = raw.trim();
          if (!clean) return;
          const lower = clean.toLowerCase();
          if (lower === canonicalLower) return;
          if (!aliasMap.has(lower)) {
            aliasMap.set(lower, clean);
          }
        };

        const allProducts = [keepProduct, ...mergeProducts];
        for (const prod of allProducts) {
          addAliasCandidate(prod.name);
          for (const a of prod.aliases ?? []) {
            addAliasCandidate(a);
          }
        }

        const sortedByUpdated = [...allProducts].sort(
          (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
        );
        const latestProduct = sortedByUpdated[0];
        const latestSupplier =
          sortedByUpdated.find((p) => Boolean(p.lastSupplier?.trim()))?.lastSupplier ?? keepProduct.lastSupplier;

        const combinedHistory = allProducts
          .flatMap((p) => p.priceHistory ?? [])
          .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

        const mergedProduct: Product = {
          ...keepProduct,
          name: canonicalName,
          aliases: aliasMap.size > 0 ? Array.from(aliasMap.values()) : undefined,
          category: group.category,
          price: roundUnitPrice(latestProduct.price, keepProduct.unit),
          updatedAt: now,
          lastSupplier: latestSupplier,
          priceHistory: combinedHistory.length > 0 ? combinedHistory : keepProduct.priceHistory,
        };

        mergedKeepMap.set(keepProduct.id, mergedProduct);
        keptIdsUpdatedByMerge.add(keepProduct.id);
        redirectMap.set(keepProduct.id, {
          keepId: keepProduct.id,
          productName: mergedProduct.name,
          unit: mergedProduct.unit,
          category: mergedProduct.category,
          unitPrice: mergedProduct.price,
        });

        for (const mp of mergeProducts) {
          removedIds.add(mp.id);
          redirectMap.set(mp.id, {
            keepId: keepProduct.id,
            productName: mergedProduct.name,
            unit: mergedProduct.unit,
            category: mergedProduct.category,
            unitPrice: mergedProduct.price,
          });
        }
      }

      const nextProducts = prev.products
        .filter((p) => !removedIds.has(p.id))
        .map((p) => {
          const merged = mergedKeepMap.get(p.id);
          if (merged) return merged;
          const nextCat = categoryPatchMap.get(p.id);
          if (nextCat && !keptIdsUpdatedByMerge.has(p.id) && nextCat !== p.category) {
            return {
              ...p,
              category: nextCat,
              updatedAt: now,
            };
          }
          return p;
        });

      return {
        ...prev,
        products: nextProducts,
      };
    });

    setDraftLines((prev) =>
      prev.map((line) => {
        const redirected = redirectMap.get(line.productId);
        if (redirected) {
          return {
            ...line,
            productId: redirected.keepId,
            productName: redirected.productName,
            unit: redirected.unit,
            category: redirected.category,
            unitPrice: redirected.unitPrice,
          };
        }
        const nextCat = categoryPatchMap.get(line.productId);
        if (nextCat && nextCat !== line.category) {
          return { ...line, category: nextCat };
        }
        return line;
      })
    );
  };

  const handleSaveWriteOff = async (doc: {
    dateKey: string;
    staffCount: number;
    comment: string;
    items: WriteOffItem[];
    totalAmount: number;
  }): Promise<{ ok: boolean; error?: string }> => {
    if (currentUser?.role === 'staff') {
      const roomId = getSyncRoomId();
      pendingMutationCountRef.current += 1;
      try {
        const res = await submitWriteOffRequest(roomId, {
          dateKey: doc.dateKey || getTodayDateKey(),
          staffCount: doc.staffCount,
          comment: doc.comment,
          items: doc.items,
        });
        if (!res.ok) {
          return { ok: false, error: res.error };
        }
        if (res.data) {
          const prevProducts = databaseRef.current?.products ?? [];
          const nextDb: AppDatabase = {
            ...res.data,
            products: res.data.products.length > 0 ? res.data.products : prevProducts,
          };
          setSyncedDatabase(nextDb);
          void saveDatabase(nextDb);
        } else if (res.request && databaseRef.current) {
          const next: AppDatabase = {
            ...databaseRef.current,
            requests: [res.request, ...(databaseRef.current.requests || [])],
          };
          setSyncedDatabase(next);
          void saveDatabase(next);
        }
        return { ok: true };
      } finally {
        pendingMutationCountRef.current = Math.max(0, pendingMutationCountRef.current - 1);
      }
    }

    const created: WriteOff = {
      id: `wo-${Date.now()}`,
      createdAt: new Date().toISOString(),
      dateKey: doc.dateKey || getTodayDateKey(),
      staffCount: doc.staffCount,
      comment: doc.comment,
      items: doc.items,
      totalAmount: doc.totalAmount,
    };

    persist((prev) => ({
      ...prev,
      writeOffs: [created, ...prev.writeOffs],
    }));
    return { ok: true };
  };

  const handleApproveRequest = async (id: string): Promise<{ ok: boolean; error?: string }> => {
    const roomId = getSyncRoomId();
    pendingMutationCountRef.current += 1;
    try {
      const res = await decideWriteOffRequest(roomId, id, 'approve');
      if (!res.ok) {
        return { ok: false, error: res.error };
      }
      if (res.data) {
        setSyncedDatabase(res.data);
        void saveDatabase(res.data);
      }
      return { ok: true };
    } finally {
      pendingMutationCountRef.current = Math.max(0, pendingMutationCountRef.current - 1);
    }
  };

  const handleRejectRequest = async (id: string): Promise<{ ok: boolean; error?: string }> => {
    const roomId = getSyncRoomId();
    pendingMutationCountRef.current += 1;
    try {
      const res = await decideWriteOffRequest(roomId, id, 'reject');
      if (!res.ok) {
        return { ok: false, error: res.error };
      }
      if (res.data) {
        setSyncedDatabase(res.data);
        void saveDatabase(res.data);
      }
      return { ok: true };
    } finally {
      pendingMutationCountRef.current = Math.max(0, pendingMutationCountRef.current - 1);
    }
  };

  const handleDeleteRequest = async (id: string): Promise<{ ok: boolean; error?: string }> => {
    const roomId = getSyncRoomId();
    pendingMutationCountRef.current += 1;
    try {
      const res = await deleteWriteOffRequest(roomId, id);
      if (!res.ok) {
        return { ok: false, error: res.error };
      }
      if (res.data) {
        setSyncedDatabase(res.data);
        void saveDatabase(res.data);
      }
      return { ok: true };
    } finally {
      pendingMutationCountRef.current = Math.max(0, pendingMutationCountRef.current - 1);
    }
  };

  const handleApproveUser = async (id: string): Promise<{ ok: boolean; error?: string }> => {
    const res = await decideUserRegistration(id, 'approve');
    if (!res.ok) {
      return { ok: false, error: res.error };
    }
    if (res.users) {
      setManagedUsers(res.users);
    }
    return { ok: true };
  };

  const handleRejectUser = async (id: string): Promise<{ ok: boolean; error?: string }> => {
    const res = await decideUserRegistration(id, 'reject');
    if (!res.ok) {
      return { ok: false, error: res.error };
    }
    if (res.users) {
      setManagedUsers(res.users);
    }
    return { ok: true };
  };

  const handleDeleteUser = async (id: string): Promise<{ ok: boolean; error?: string }> => {
    const res = await deleteManagedUser(id);
    if (!res.ok) {
      return { ok: false, error: res.error };
    }
    if (res.users) {
      setManagedUsers(res.users);
    }
    return { ok: true };
  };

  const handleUpdateWriteOff = (
    id: string,
    doc: {
      dateKey: string;
      staffCount: number;
      comment: string;
      items: WriteOffItem[];
      totalAmount: number;
    }
  ): { ok: boolean } => {
    persist((prev) => ({
      ...prev,
      writeOffs: prev.writeOffs.map((w) =>
        w.id === id
          ? {
              ...w,
              dateKey: doc.dateKey || w.dateKey,
              staffCount: doc.staffCount,
              comment: doc.comment,
              items: doc.items,
              totalAmount: doc.totalAmount,
            }
          : w
      ),
    }));
    return { ok: true };
  };

  const handleDeleteWriteOff = (id: string) => {
    persist((prev) => ({
      ...prev,
      writeOffs: prev.writeOffs.filter((w) => w.id !== id),
    }));
  };

  const handleApplyOcrUpdates = (payload: {
    supplierName: string;
    invoiceNumber: string;
    invoiceDate: string;
    rows: Array<{
      name: string;
      quantity: number;
      unit: UnitType;
      unitPrice: number;
      matchedProductId: string;
      newCategory: CategoryType;
    }>;
  }) => {
    if (!database) {
      return { updatedCount: 0, addedCount: 0, appliedProducts: [] };
    }

    const now = new Date().toISOString();
    let updatedCount = 0;
    let addedCount = 0;
    const nextProducts = [...database.products];
    const appliedProducts: Array<{ product: Product; quantity: number }> = [];

    for (const row of payload.rows) {
      const cleanPrice = roundUnitPrice(row.unitPrice, row.unit);
      if (row.matchedProductId) {
        const idx = nextProducts.findIndex((p) => p.id === row.matchedProductId);
        if (idx >= 0) {
          const existing = nextProducts[idx];
          const existingAliases = existing.aliases ?? [];
          const normalizedRowName = row.name.trim();
          const shouldRememberAlias =
            normalizedRowName.length > 0 &&
            normalizedRowName.toLowerCase() !== existing.name.toLowerCase() &&
            !existingAliases.some((a) => a.toLowerCase() === normalizedRowName.toLowerCase());
          const nextAliases = shouldRememberAlias
            ? [...existingAliases, normalizedRowName]
            : existingAliases;

          const updated: Product = {
            ...existing,
            aliases: nextAliases.length > 0 ? nextAliases : undefined,
            unit: row.unit,
            price: cleanPrice,
            updatedAt: now,
            lastSupplier: payload.supplierName || existing.lastSupplier,
            priceHistory: [
              ...existing.priceHistory,
              {
                price: cleanPrice,
                date: now,
                source: 'ocr',
                supplier: payload.supplierName || undefined,
              },
            ],
          };
          nextProducts[idx] = updated;
          updatedCount += 1;
          appliedProducts.push({ product: updated, quantity: row.quantity });
          continue;
        }
      }

      const created: Product = {
        id: `prod-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: row.name,
        unit: row.unit,
        category: row.newCategory,
        price: cleanPrice,
        updatedAt: now,
        lastSupplier: payload.supplierName || undefined,
        priceHistory: [
          {
            price: cleanPrice,
            date: now,
            source: 'ocr',
            supplier: payload.supplierName || undefined,
          },
        ],
      };
      nextProducts.unshift(created);
      addedCount += 1;
      appliedProducts.push({ product: created, quantity: row.quantity });
    }

    const logEntry = {
      id: `ocrlog-${Date.now()}`,
      scannedAt: now,
      supplierName: payload.supplierName,
      invoiceNumber: payload.invoiceNumber,
      invoiceDate: payload.invoiceDate,
      itemsCount: payload.rows.length,
      updatedCount,
      addedCount,
    };

    persist((prev) => ({
      ...prev,
      products: nextProducts,
      ocrLogs: [logEntry, ...prev.ocrLogs],
    }));

    return { updatedCount, addedCount, appliedProducts };
  };

  const handleTransferToWriteOff = (lines: DraftLine[]) => {
    setDraftLines((prev) => [...prev, ...lines]);
    setActiveTab('writeoff');
  };

  const handleImportDatabase = (db: AppDatabase) => {
    const nextDb: AppDatabase = {
      ...db,
      updatedAt: new Date().toISOString(),
    };
    setSyncedDatabase(nextDb);
    pendingMutationCountRef.current += 1;
    syncQueueRef.current = syncQueueRef.current
      .then(async () => {
        await saveDatabase(nextDb);
        await pushCloudDatabase(getSyncRoomId(), nextDb);
      })
      .finally(() => {
        pendingMutationCountRef.current = Math.max(0, pendingMutationCountRef.current - 1);
      });
  };

  const handleResetDatabase = () => {
    const fresh = createInitialDatabase();
    setSyncedDatabase(fresh);
    setDraftLines([]);
    pendingMutationCountRef.current += 1;
    syncQueueRef.current = syncQueueRef.current
      .then(async () => {
        await saveDatabase(fresh);
        await pushCloudDatabase(getSyncRoomId(), fresh);
      })
      .finally(() => {
        pendingMutationCountRef.current = Math.max(0, pendingMutationCountRef.current - 1);
      });
  };

  const handleLogout = () => {
    clearAuthSession();
    setSessionNotice(null);
    setCurrentUser(null);
    setManagedUsers([]);
    setOnlineUsers([]);
    setChatUnreadCount(0);
    setChatOpen(false);
    setSyncedDatabase(null);
    setDraftLines([]);
    setActiveTab('writeoff');
  };

  if (!currentUser) {
    return (
      <AuthModal
        sessionNotice={sessionNotice}
        onAuthSuccess={({ token, user, remember }) => {
          setSessionNotice(null);
          saveAuthSession(token, user, remember);
          setCurrentUser(user);
          setActiveTab('writeoff');
        }}
      />
    );
  }

  if (!database) {
    return (
      <div className="min-h-screen bg-[#121619] text-slate-200 flex flex-col items-center justify-center gap-3">
        <Loader2 className="w-7 h-7 animate-spin text-amber-500" />
        <span className="text-sm text-slate-400">Загрузка данных кухни...</span>
      </div>
    );
  }

  const isStaff = currentUser.role === 'staff';
  const pendingRequestsCount = (database.requests || []).filter((r) => r.status === 'pending').length;
  const pendingUsersCount = isStaff ? 0 : managedUsers.filter((u) => u.status === 'pending').length;
  const totalRequestsBadge = pendingRequestsCount + pendingUsersCount;

  const NAV_ITEMS = BASE_NAV_ITEMS.filter((item) => {
    if (isStaff && item.id !== 'writeoff') {
      return false;
    }
    return true;
  });

  const mobileColsClass = MOBILE_GRID_COLS[NAV_ITEMS.length] || 'grid-cols-1';

  return (
    <div className="min-h-screen bg-[#121619] text-[#e5e7eb] flex flex-col selection:bg-amber-500/30 selection:text-amber-200">
      <OfflineBanner />

      {/* Mobile Top Bar */}
      <header className="md:hidden bg-[#181c22] border-b border-[#2a323d] px-4 h-13 flex items-center justify-between gap-2 shadow-md">
        <span className="text-sm font-extrabold tracking-wider text-amber-500 uppercase flex items-center gap-1.5 font-serif shrink-0">
          <span>⚔️</span> ОАО СмоRRик
        </span>
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setChatOpen(true)}
            title="Открыть чат и посмотреть кто онлайн"
            className="px-2 py-1 rounded-lg bg-slate-800/90 border border-slate-700 text-[11px] font-semibold text-slate-200 inline-flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <span className="w-2 h-2 rounded-full bg-emerald-400" />
            <span className="font-num">{Math.max(1, onlineUsers.length)}</span>
            {chatUnreadCount > 0 && (
              <span className="px-1 rounded bg-amber-500 text-slate-950 font-num text-[10px] font-bold">
                +{chatUnreadCount}
              </span>
            )}
          </button>
          <span className="text-xs text-slate-300 font-medium truncate max-w-[100px]">
            {currentUser.name}
          </span>
          <button
            type="button"
            onClick={handleLogout}
            title="Выйти"
            className="p-1.5 rounded-lg bg-slate-800 text-slate-300 hover:text-white cursor-pointer shrink-0"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Desktop Top Bar */}
      <header className="hidden md:block sticky top-0 z-30 bg-[#181c22]/95 backdrop-blur-md border-b border-[#2a323d] shadow-lg">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setActiveTab('writeoff')}
            className="text-base font-extrabold tracking-wider text-amber-500 hover:text-amber-400 whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-2 font-serif uppercase"
          >
            <span className="text-xl">🪓</span> ОАО СмоRRик Кузня
          </button>

          <nav className="flex items-center gap-5" aria-label="Основная навигация">
            {NAV_ITEMS.map((item) => {
              const active = activeTab === item.id;
              const badge = item.id === 'requests' && !isStaff && totalRequestsBadge > 0 ? totalRequestsBadge : 0;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`relative py-2 px-1 text-sm font-semibold tracking-wide transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5 ${
                    active
                      ? 'text-amber-400 font-bold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <span>{item.label}</span>
                  {badge > 0 && (
                    <span className="px-1.5 py-0.5 bg-amber-500 text-slate-950 font-bold text-[11px] rounded-full font-num leading-none">
                      {badge}
                    </span>
                  )}
                  {active && (
                    <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-amber-500 rounded-full shadow-[0_0_8px_rgba(245,158,11,0.6)]" />
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setChatOpen(true)}
              title={
                onlineUsers.length > 0
                  ? `Сейчас онлайн: ${onlineUsers.map((u) => u.name).join(', ')}`
                  : 'Открыть чат команды и список онлайн'
              }
              className="min-h-[38px] px-3 py-1.5 rounded-xl bg-slate-800/90 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-2"
            >
              <span className="relative flex h-2 w-2 shrink-0">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
              </span>
              <span>Онлайн: {Math.max(1, onlineUsers.length)}</span>
              {chatUnreadCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-amber-500 text-slate-950 font-num text-[10px] font-bold leading-none">
                  +{chatUnreadCount}
                </span>
              )}
            </button>

            {!isStaff && (
              <button
                type="button"
                onClick={() => setActiveTab('ocr')}
                className="min-h-[40px] px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-xs font-bold text-slate-950 transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-md flex items-center gap-1.5"
              >
                <span>📜</span> Скан накладной
              </button>
            )}

            <div className="flex items-center gap-2 pl-3 border-l border-slate-700">
              <div className="text-right">
                <div className="text-xs font-bold text-slate-200">{currentUser.name}</div>
                <div className="text-[10px] text-amber-400 font-medium">
                  {isStaff ? '👨‍🍳 Сотрудник' : '⭐ Администратор'}
                </div>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                title="Выйти из аккаунта"
                className="p-2 rounded-xl bg-slate-800 text-slate-300 hover:text-white hover:bg-slate-700 transition-colors cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-3.5 sm:px-6 pt-4 sm:pt-6 pb-24 md:pb-10">
        {activeTab === 'writeoff' && (
          <WriteOffView
            products={database.products}
            writeOffs={database.writeOffs}
            requests={database.requests || []}
            isStaff={isStaff}
            currentUserId={currentUser.id}
            currentUserName={currentUser.name}
            draftLines={draftLines}
            setDraftLines={setDraftLines}
            onSaveWriteOff={handleSaveWriteOff}
            onUpdateWriteOff={handleUpdateWriteOff}
            onDeleteWriteOff={handleDeleteWriteOff}
            onQuickAddCatalogProduct={handleAddProduct}
          />
        )}

        {activeTab === 'requests' && !isStaff && (
          <RequestsAdminView
            requests={database.requests || []}
            users={managedUsers}
            syncRoomId={getSyncRoomId()}
            defaultRoomId={DEFAULT_ROOM}
            onRefresh={refreshCloudAndUsersNow}
            onResetRoom={() => {
              resetSyncRoomId();
              void refreshCloudAndUsersNow();
            }}
            onApprove={handleApproveRequest}
            onReject={handleRejectRequest}
            onDelete={handleDeleteRequest}
            onApproveUser={handleApproveUser}
            onRejectUser={handleRejectUser}
            onDeleteUser={handleDeleteUser}
          />
        )}

        {activeTab === 'ocr' && !isStaff && (
          <OcrInvoiceView
            products={database.products}
            ocrLogs={database.ocrLogs}
            onApplyPriceUpdates={handleApplyOcrUpdates}
            onTransferToWriteOff={handleTransferToWriteOff}
          />
        )}

        {activeTab === 'catalog' && !isStaff && (
          <CatalogView
            products={database.products}
            onAddProduct={handleAddProduct}
            onUpdateProduct={handleUpdateProduct}
            onDeleteProduct={handleDeleteProduct}
            onApplyCatalogCleanup={handleApplyCatalogCleanup}
          />
        )}

        {activeTab === 'reports' && !isStaff && (
          <ReportsView
            database={database}
            onImportDatabase={handleImportDatabase}
            onResetDatabase={handleResetDatabase}
          />
        )}
      </main>

      {/* Mobile Bottom Tab Bar */}
      <nav
        aria-label="Нижняя навигация"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#181c22]/95 backdrop-blur-md border-t border-[#2a323d] pb-safe shadow-2xl"
      >
        <div className={`grid ${mobileColsClass} h-16`}>
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            const badge = item.id === 'requests' && !isStaff && totalRequestsBadge > 0 ? totalRequestsBadge : 0;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`relative min-h-[48px] flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer ${
                  active ? 'text-amber-400 font-bold' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className={`w-5 h-5 ${active ? 'stroke-[2.25] text-amber-500' : 'stroke-[1.75]'}`} />
                <span className="text-[11px] font-semibold tracking-tight whitespace-nowrap">
                  {item.shortLabel}
                </span>
                {badge > 0 && (
                  <span className="absolute top-2 right-4 px-1.5 py-0.5 bg-amber-500 text-slate-950 font-bold text-[10px] rounded-full font-num leading-none">
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>

      <StaffChatWidget
        currentUserId={currentUser.id}
        currentUserName={currentUser.name}
        currentUserRole={currentUser.role}
        roomId={getSyncRoomId()}
        open={chatOpen}
        onOpenChange={setChatOpen}
        onPresenceChange={(users) => {
          queueMicrotask(() => setOnlineUsers(users));
        }}
        onUnreadCountChange={(count) => {
          queueMicrotask(() => setChatUnreadCount(count));
        }}
        bottomOffsetClass="bottom-20 md:bottom-6 right-4 md:right-6"
      />
    </div>
  );
}
