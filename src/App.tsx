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
  decideUserRegistration,
  decideWriteOffRequest,
  deleteManagedUser,
  deleteWriteOffRequest,
  fetchCloudDatabase,
  fetchManagedUsers,
  getSyncRoomId,
  type ManagedUser,
  pushCloudDatabase,
  setAuthToken,
  setSyncRoomId,
  submitWriteOffRequest,
  subscribeToCloudRoom,
} from './lib/teamSync';
import { getTodayDateKey, roundMoney } from './lib/utils';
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
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [managedUsers, setManagedUsers] = useState<ManagedUser[]>([]);
  
  const databaseRef = useRef<AppDatabase | null>(null);
  const syncQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingMutationCountRef = useRef(0);
  const sseUnsubscribeRef = useRef<(() => void) | null>(null);
  const isOnlineRef = useRef(navigator.onLine);

  const setSyncedDatabase = (next: AppDatabase | null) => {
    databaseRef.current = next;
    setDatabase(next);
  };

  // Capture invite room parameter from URL on initial mount
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const groupParam = params.get('group');
    if (groupParam) {
      setSyncRoomId(groupParam);
    }
  }, []);

  // FIX FOR IOS: Robust sync effect with forced reconnection and read-unlock
  useEffect(() => {
    if (!currentUser) return;
    let active = true;
    const roomId = getSyncRoomId();

    // FIX: Removed pendingMutationCount check for READ operations
    const applyRemoteIfFresh = (remote: AppDatabase) => {
      if (!active) return;
      
      const prev = databaseRef.current;
      // Preserve local products if remote room was initialized only from a staff request before admin synced
      const merged: AppDatabase =
        remote.products.length === 0 && prev && prev.products.length > 0
          ? { ...remote, products: prev.products }
          : remote;

      // Less strict comparison to prevent iOS from missing updates due to timestamp precision issues
      if (prev && prev.updatedAt && merged.updatedAt) {
        const sameTime = prev.updatedAt === merged.updatedAt;
        const sameLengths = 
          prev.products.length === merged.products.length &&
          prev.writeOffs.length === merged.writeOffs.length &&
          (prev.requests?.length ?? 0) === (merged.requests?.length ?? 0);
        
        if (sameTime && sameLengths) return;
      }

      setSyncedDatabase(merged);
      void saveDatabase(merged);
    };

    const loadUsersList = async () => {
      if (!active || currentUser.role !== 'admin') return;
      try {
        const list = await fetchManagedUsers();
        if (active) setManagedUsers(list);
      } catch (e) { console.warn('Failed to load users:', e); }
    };

    // FIX: Added retry logic for iOS Safari flaky connections
    const fetchWithRetry = async (fn: () => Promise<any>, retries = 3, delay = 1000) => {
      for (let i = 0; i < retries; i++) {
        if (!isOnlineRef.current) {
          await new Promise(r => setTimeout(r, delay));
          continue;
        }
        try {
          return await fn();
        } catch (e) {
          if (i === retries - 1) throw e;
          await new Promise(r => setTimeout(r, delay * Math.pow(2, i)));
        }
      }
    };

    const syncNow = async () => {
      if (!active || !isOnlineRef.current) return;
      try {
        const remote = await fetchWithRetry(() => fetchCloudDatabase(roomId));
        if (remote && Array.isArray(remote.products)) {
          applyRemoteIfFresh(remote);
        }
        if (currentUser.role === 'admin') void loadUsersList();
      } catch (e) { console.warn('Sync failed:', e); }
    };

    const syncInitial = async () => {
      if (currentUser.role === 'admin') void loadUsersList();
      
      const localDb = await loadDatabase();
      if (!active) return;

      // FIX: Retry cloud fetch on initial load
      let remote: AppDatabase | null = null;
      try {
        remote = await fetchWithRetry(() => fetchCloudDatabase(roomId), 3, 1500);
      } catch (e) { console.warn('Initial cloud fetch failed:', e); }

      if (!active) return;

      if (remote && Array.isArray(remote.products)) {
        const merged: AppDatabase =
          remote.products.length === 0 && localDb.products.length > 0
            ? { ...remote, products: localDb.products }
            : remote;
        setSyncedDatabase(merged);
        await saveDatabase(merged);
        if (remote.products.length === 0 && currentUser.role === 'admin') {
          await pushCloudDatabase(roomId, merged);
        }
        return;
      }

      // Fallback: If cloud empty but user exists, keep local DB visible immediately
      setSyncedDatabase(localDb);
      if (currentUser.role === 'admin' && isOnlineRef.current) {
        await pushCloudDatabase(roomId, localDb);
      }
    };

    void syncInitial();

    // Subscribe to SSE
    sseUnsubscribeRef.current = subscribeToCloudRoom(roomId, applyRemoteIfFresh, () => {
      void loadUsersList();
    });

    // FIX FOR IOS: Force reconnect SSE and sync on focus/visibility
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible' || document.hasFocus()) {
        isOnlineRef.current = navigator.onLine;
        // Force SSE reconnection because Safari kills it in background
        if (sseUnsubscribeRef.current) {
          sseUnsubscribeRef.current();
          sseUnsubscribeRef.current = subscribeToCloudRoom(roomId, applyRemoteIfFresh, () => {
            void loadUsersList();
          });
        }
        void syncNow();
      }
    };

    const handleOnline = () => {
      isOnlineRef.current = true;
      void syncNow();
    };
    
    const handleOffline = () => {
      isOnlineRef.current = false;
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    // Reduced polling interval for better iOS responsiveness
    const interval = setInterval(() => {
      if (isOnlineRef.current) void syncNow();
    }, 7000);

    return () => {
      active = false;
      if (sseUnsubscribeRef.current) sseUnsubscribeRef.current();
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      clearInterval(interval);
    };
  }, [currentUser]);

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
    const created: Product = {
      id: `prod-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: item.name,
      aliases: item.aliases && item.aliases.length > 0 ? item.aliases : undefined,
      unit: item.unit,
      category: item.category,
      price: roundMoney(item.price),
      updatedAt: now,
      lastSupplier: item.supplier,
      priceHistory: [{ price: roundMoney(item.price), date: now, source: 'manual', supplier: item.supplier }],
    };
    persist((prev) => ({ ...prev, products: [created, ...prev.products] }));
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
    const cleanPrice = roundMoney(patch.price);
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
    persist((prev) => ({ ...prev, products: prev.products.filter((p) => p.id !== id) }));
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
          if (!aliasMap.has(lower)) aliasMap.set(lower, clean);
        };

        const allProducts = [keepProduct, ...mergeProducts];
        for (const prod of allProducts) {
          addAliasCandidate(prod.name);
          for (const a of prod.aliases ?? []) addAliasCandidate(a);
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
          price: roundMoney(latestProduct.price),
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
            return { ...p, category: nextCat, updatedAt: now };
          }
          return p;
        });

      return { ...prev, products: nextProducts };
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
        if (nextCat && nextCat !== line.category) return { ...line, category: nextCat };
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
        if (!res.ok) return { ok: false, error: res.error };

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
    persist((prev) => ({ ...prev, writeOffs: [created, ...prev.writeOffs] }));
    return { ok: true };
  };

  const handleApproveRequest = async (id: string): Promise<{ ok: boolean; error?: string }> => {
    const roomId = getSyncRoomId();
    pendingMutationCountRef.current += 1;
    try {
      const res = await decideWriteOffRequest(roomId, id, 'approve');
      if (!res.ok) return { ok: false, error: res.error };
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
      if (!res.ok) return { ok: false, error: res.error };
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
      if (!res.ok) return { ok: false, error: res.error };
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
    if (!res.ok) return { ok: false, error: res.error };
    if (res.users) setManagedUsers(res.users);
    return { ok: true };
  };

  const handleRejectUser = async (id: string): Promise<{ ok: boolean; error?: string }> => {
    const res = await decideUserRegistration(id, 'reject');
    if (