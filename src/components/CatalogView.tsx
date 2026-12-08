import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Check,
  Edit3,
  ExternalLink,
  Globe,
  Layers,
  Loader2,
  MapPin,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { CATEGORIES, UNITS } from '../lib/storage';
import { getAuthHeaders, parseJsonResponse, requestCatalogCleanup } from '../lib/teamSync';
import { formatDateTimeRu, formatRub, formatUnitPriceRub, roundMoney, roundUnitPrice } from '../lib/utils';
import type {
  CatalogCategoryUpdate,
  CatalogCleanupPlan,
  CatalogMergeGroup,
  CategoryType,
  Product,
  UnitType,
} from '../types';

interface IrkutskPortal {
  id: string;
  name: string;
  badge: string;
  description: string;
  url: string;
}

interface WebSearchResult {
  title: string;
  snippet: string;
  url: string;
  domain?: string;
}

interface LookupData {
  query: string;
  productName: string;
  unit?: string;
  city?: string;
  irkutskPortals: IrkutskPortal[];
  results: WebSearchResult[];
  wikiSummary?: string;
  sources: Array<{ title: string; url: string }>;
  summary?: string;
}

interface InlineLookupPanelProps {
  query: string;
  baseProductName: string;
  onSearch: (q: string) => void;
  loading?: boolean;
  error?: string | null;
  data?: LookupData | null;
  onClose: () => void;
}

const InlineLookupPanel: React.FC<InlineLookupPanelProps> = ({
  query,
  baseProductName,
  onSearch,
  onClose,
}) => {
  const [editableQuery, setEditableQuery] = useState(query);

  React.useEffect(() => {
    setEditableQuery(query);
  }, [query]);

  const cleanName = (editableQuery || baseProductName || query)
    .replace(/\b(купить|в\s+иркутске|иркутск|цена|стоимость|за\s+\S+)\b/gi, '')
    .trim() || editableQuery.trim() || baseProductName || 'продукт';

  const portals: IrkutskPortal[] = [
    {
      id: 'avito',
      name: 'Авито Иркутск',
      badge: 'Частники и опт',
      description: 'Фермеры, частные объявления и оптовые склады',
      url: `https://www.avito.ru/irkutsk/produkty_pitaniya?q=${encodeURIComponent(cleanName)}`,
    },
    {
      id: '2gis',
      name: '2ГИС Иркутск',
      badge: 'Карта и адреса',
      description: 'Оптовые базы, рынки и торговые точки на карте',
      url: `https://2gis.ru/irkutsk/search/${encodeURIComponent(cleanName)}`,
    },
    {
      id: 'kuper',
      name: 'Купер (СберМаркет)',
      badge: 'Доставка Иркутск',
      description: 'METRO, Лента, Слата, Командор в Иркутске',
      url: `https://kuper.ru/search?q=${encodeURIComponent(cleanName)}`,
    },
    {
      id: 'yandex',
      name: 'Яндекс Поиск',
      badge: 'Цены в магазинах',
      description: `Поиск предложений на «${cleanName}» в магазинах города`,
      url: `https://yandex.ru/search/?text=${encodeURIComponent(`${cleanName} купить в Иркутске`)}`,
    },
    {
      id: 'market',
      name: 'Яндекс Маркет',
      badge: 'Маркетплейс',
      description: 'Каталог товаров с доставкой в Иркутск',
      url: `https://market.yandex.ru/search?text=${encodeURIComponent(cleanName)}`,
    },
  ];

  return (
    <div className="mt-3 rounded-2xl border border-teal-200/90 bg-gradient-to-b from-teal-50/70 via-white to-slate-50/50 p-3 sm:p-4 shadow-xs space-y-3 animate-in fade-in duration-200">
      {/* Header bar */}
      <div className="flex items-center justify-between gap-2 border-b border-teal-100/80 pb-2.5">
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1 rounded-md bg-teal-100 px-2 py-0.5 text-[11px] font-bold text-teal-900 shrink-0">
            <MapPin className="w-3 h-3 text-teal-700" />
            Иркутск
          </span>
          <span className="text-xs sm:text-sm font-bold text-slate-900 truncate">
            {cleanName} · Прямой переход к продавцам
          </span>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-600 hover:bg-slate-100 hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer shrink-0 transition-colors"
        >
          <X className="w-3.5 h-3.5" />
          <span>Свернуть</span>
        </button>
      </div>

      {/* Query input form for quick customization */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (editableQuery.trim()) {
            onSearch(editableQuery.trim());
          }
        }}
        className="flex gap-2"
      >
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={editableQuery}
            onChange={(e) => setEditableQuery(e.target.value)}
            placeholder="Наименование продукта для поиска у продавцов..."
            className="w-full min-h-[38px] rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-xs sm:text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-1 focus:ring-teal-600/30"
          />
        </div>
        <button
          type="submit"
          className="min-h-[38px] px-3.5 rounded-xl bg-teal-700 text-xs font-semibold text-white hover:bg-teal-800 cursor-pointer whitespace-nowrap transition-colors"
        >
          Обновить
        </button>
      </form>

      {/* Direct Irkutsk Portals Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
        {portals.map((portal) => (
          <a
            key={portal.id}
            href={portal.url}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-xl border border-slate-200 bg-white p-3 hover:border-teal-500 hover:bg-teal-50/40 hover:shadow-xs transition-all group flex flex-col justify-between"
          >
            <div>
              <div className="flex items-center justify-between gap-1">
                <span className="text-sm font-bold text-slate-900 group-hover:text-teal-800 transition-colors">
                  {portal.name}
                </span>
                <ExternalLink className="w-4 h-4 text-slate-400 group-hover:text-teal-700 shrink-0" />
              </div>
              <div className="text-[11px] text-teal-700 font-semibold mt-0.5">
                {portal.badge}
              </div>
            </div>
            <div className="text-xs text-slate-500 mt-1.5 leading-snug">
              {portal.description}
            </div>
          </a>
        ))}
      </div>
    </div>
  );
};

interface CatalogViewProps {
  products: Product[];
  onAddProduct: (item: { name: string; aliases?: string[]; unit: UnitType; category: CategoryType; price: number; supplier?: string }) => void;
  onUpdateProduct: (id: string, patch: { name: string; aliases?: string[]; unit: UnitType; category: CategoryType; price: number; supplier?: string }) => void;
  onDeleteProduct: (id: string) => void;
  onApplyCatalogCleanup?: (plan: CatalogCleanupPlan) => void;
}

interface EditableMergeGroup extends CatalogMergeGroup {
  selected: boolean;
}

interface EditableCategoryUpdate extends CatalogCategoryUpdate {
  selected: boolean;
}

export const CatalogView: React.FC<CatalogViewProps> = ({
  products,
  onAddProduct,
  onUpdateProduct,
  onDeleteProduct,
  onApplyCatalogCleanup,
}) => {
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<'Все' | CategoryType>('Все');
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Form state
  const isOnline = useOnlineStatus();
  const [formName, setFormName] = useState('');
  const [formAliases, setFormAliases] = useState<string[]>([]);
  const [newAliasInput, setNewAliasInput] = useState('');
  const [keepOldNameAlias, setKeepOldNameAlias] = useState(true);
  const [formUnit, setFormUnit] = useState<UnitType>('кг');
  const [formCategory, setFormCategory] = useState<CategoryType>('Бакалея');
  const [formPrice, setFormPrice] = useState('');
  const [formSupplier, setFormSupplier] = useState('');
  const [formPackWeight, setFormPackWeight] = useState('');
  const [formError, setFormError] = useState('');

  // Web lookup state (Irkutsk Portals + Local News & Web)
  const [expandedLookupId, setExpandedLookupId] = useState<string | null>(null);
  const [lookupQuery, setLookupQuery] = useState('');
  const [lookupUnit, setLookupUnit] = useState<UnitType>('кг');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupData, setLookupData] = useState<LookupData | null>(null);
  const lookupReqIdRef = useRef(0);

  // AI Catalog Cleanup state
  const [cleanupLoading, setCleanupLoading] = useState(false);
  const [cleanupBanner, setCleanupBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isCleanupModalOpen, setIsCleanupModalOpen] = useState(false);
  const [cleanupMerges, setCleanupMerges] = useState<EditableMergeGroup[]>([]);
  const [cleanupCategories, setCleanupCategories] = useState<EditableCategoryUpdate[]>([]);

  const productLookupMap = useMemo(
    () => new Map<string, Product>(products.map((p) => [p.id, p])),
    [products]
  );

  const handleAnalyzeCatalog = async () => {
    if (products.length === 0 || cleanupLoading) return;
    setCleanupBanner(null);

    if (!isOnline) {
      setCleanupBanner({
        type: 'error',
        text: 'Нет подключения к интернету. Умный разбор справочника требует сеть.',
      });
      return;
    }

    setCleanupLoading(true);
    try {
      const plan = await requestCatalogCleanup(products);
      if (plan.mergeGroups.length === 0 && plan.categoryUpdates.length === 0) {
        setCleanupBanner({
          type: 'success',
          text: 'Справочник уже в порядке — дублей и неверных категорий не найдено.',
        });
        return;
      }

      setCleanupMerges(plan.mergeGroups.map((g) => ({ ...g, selected: true })));
      setCleanupCategories(plan.categoryUpdates.map((c) => ({ ...c, selected: true })));
      setIsCleanupModalOpen(true);
    } catch (err: unknown) {
      setCleanupBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Не удалось проанализировать справочник.',
      });
    } finally {
      setCleanupLoading(false);
    }
  };

  const handleConfirmCleanup = () => {
    if (!onApplyCatalogCleanup) {
      setIsCleanupModalOpen(false);
      return;
    }
    const selectedMerges: CatalogMergeGroup[] = cleanupMerges
      .filter((g) => g.selected && g.canonicalName.trim().length > 0)
      .map(({ selected: _selected, ...rest }) => ({
        ...rest,
        canonicalName: rest.canonicalName.trim(),
      }));

    const selectedCategories: CatalogCategoryUpdate[] = cleanupCategories
      .filter((c) => c.selected && c.newCategory !== c.oldCategory)
      .map(({ selected: _selected, ...rest }) => rest);

    onApplyCatalogCleanup({
      mergeGroups: selectedMerges,
      categoryUpdates: selectedCategories,
    });

    const mergedItemsCount = selectedMerges.reduce((sum, g) => sum + g.mergeIds.length, 0);
    setIsCleanupModalOpen(false);
    setCleanupBanner({
      type: 'success',
      text: `Порядок наведён: объединено дублей — ${mergedItemsCount}, обновлено категорий — ${selectedCategories.length}. Изменения отправлены команде.`,
    });
  };

  const runWebLookup = async (queryText: string, unit: UnitType = 'кг', targetId: string) => {
    const trimmed = queryText.trim();
    if (!trimmed) return;

    // Automatically ensure "купить в Иркутске" is part of the search query as requested
    const fullQuery = /иркутск/i.test(trimmed) ? trimmed : `${trimmed} купить в Иркутске`;

    setExpandedLookupId(targetId);
    setLookupQuery(fullQuery);
    setLookupUnit(unit);
    setLookupError(null);

    const reqId = ++lookupReqIdRef.current;

    if (!isOnline) {
      setLookupLoading(false);
      setLookupError('Нет подключения к интернету. Поиск информации требует сеть.');
      return;
    }

    setLookupLoading(true);
    try {
      const response = await fetch('/api/product-lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({ productName: fullQuery, unit }),
      });
      const data = await parseJsonResponse<Partial<LookupData> & { error?: string }>(
        response,
        'Не удалось найти информацию о продукте.'
      );
      if (reqId !== lookupReqIdRef.current) return;
      if (!response.ok) {
        throw new Error(data.error || 'Не удалось найти информацию о продукте.');
      }
      setLookupData({
        query: data.query || fullQuery,
        productName: data.productName || trimmed,
        unit: data.unit || unit,
        city: data.city || 'Иркутск',
        irkutskPortals: Array.isArray(data.irkutskPortals) ? data.irkutskPortals : [],
        results: Array.isArray(data.results) ? data.results : [],
        wikiSummary: data.wikiSummary,
        sources: Array.isArray(data.sources) ? data.sources : [],
        summary: data.summary,
      });
    } catch (err: unknown) {
      if (reqId !== lookupReqIdRef.current) return;
      setLookupError(err instanceof Error ? err.message : 'Ошибка поиска в интернете.');
    } finally {
      if (reqId === lookupReqIdRef.current) {
        setLookupLoading(false);
      }
    }
  };

  const toggleProductLookup = (product: Product) => {
    if (expandedLookupId === product.id) {
      setExpandedLookupId(null);
    } else {
      void runWebLookup(product.name, product.unit, product.id);
    }
  };

  const toggleTopSearchLookup = () => {
    if (expandedLookupId === 'top-search') {
      setExpandedLookupId(null);
    } else {
      const q = search.trim();
      void runWebLookup(q ? q : 'купить в Иркутске', 'кг', 'top-search');
    }
  };

  const closeLookup = () => {
    lookupReqIdRef.current += 1;
    setExpandedLookupId(null);
  };

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products
      .filter((p) => (selectedCategory === 'Все' ? true : p.category === selectedCategory))
      .filter((p) => {
        if (!q) return true;
        if (p.name.toLowerCase().includes(q)) return true;
        if ((p.lastSupplier ?? '').toLowerCase().includes(q)) return true;
        return (p.aliases ?? []).some((a) => a.toLowerCase().includes(q));
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }, [products, search, selectedCategory]);

  const openCreateModal = () => {
    setEditingProduct(null);
    setFormName('');
    setFormAliases([]);
    setNewAliasInput('');
    setKeepOldNameAlias(true);
    setFormUnit('кг');
    setFormCategory('Бакалея');
    setFormPrice('');
    setFormSupplier('');
    setFormPackWeight('');
    setFormError('');
    setIsModalOpen(true);
  };

  const openEditModal = (product: Product) => {
    setEditingProduct(product);
    setFormName(product.name);
    setFormAliases(product.aliases ?? []);
    setNewAliasInput('');
    setKeepOldNameAlias(true);
    setFormUnit(product.unit);
    setFormCategory(product.category);
    setFormPrice(String(product.price));
    setFormSupplier(product.lastSupplier ?? '');
    setFormPackWeight('');
    setFormError('');
    setIsModalOpen(true);
  };

  const handleAddAlias = () => {
    const trimmed = newAliasInput.trim();
    if (!trimmed) return;
    const exists =
      trimmed.toLowerCase() === formName.trim().toLowerCase() ||
      formAliases.some((a) => a.toLowerCase() === trimmed.toLowerCase());
    if (!exists) {
      setFormAliases((prev) => [...prev, trimmed]);
    }
    setNewAliasInput('');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = formName.trim();
    const parsedPrice = Number(formPrice.replace(',', '.'));

    if (!trimmedName) {
      setFormError('Укажите название продукта.');
      return;
    }
    if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
      setFormError('Введите корректную цену (0 или больше).');
      return;
    }

    let nextAliases = formAliases.filter(
      (a) => a.trim().length > 0 && a.trim().toLowerCase() !== trimmedName.toLowerCase()
    );

    if (
      editingProduct &&
      keepOldNameAlias &&
      editingProduct.name.toLowerCase() !== trimmedName.toLowerCase() &&
      !nextAliases.some((a) => a.toLowerCase() === editingProduct.name.toLowerCase())
    ) {
      nextAliases = [...nextAliases, editingProduct.name];
    }

    const pendingAlias = newAliasInput.trim();
    if (
      pendingAlias &&
      pendingAlias.toLowerCase() !== trimmedName.toLowerCase() &&
      !nextAliases.some((a) => a.toLowerCase() === pendingAlias.toLowerCase())
    ) {
      nextAliases = [...nextAliases, pendingAlias];
    }

    const payload = {
      name: trimmedName,
      aliases: nextAliases,
      unit: formUnit,
      category: formCategory,
      price: roundUnitPrice(parsedPrice, formUnit),
      supplier: formSupplier.trim() || undefined,
    };

    if (editingProduct) {
      onUpdateProduct(editingProduct.id, payload);
    } else {
      onAddProduct(payload);
    }
    setIsModalOpen(false);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">Справочник цен</h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            Позиций в базе: <span className="font-num font-semibold text-slate-700">{products.length}</span>
            <span className="mx-1.5" aria-hidden="true">·</span>
            <span>Цены обновляются вручную или по фото накладной</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onApplyCatalogCleanup && (
            <button
              type="button"
              onClick={() => void handleAnalyzeCatalog()}
              disabled={products.length === 0 || cleanupLoading}
              className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.99] transition-all whitespace-nowrap shrink-0 cursor-pointer"
            >
              {cleanupLoading ? (
                <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4 shrink-0 text-amber-600" />
              )}
              <span>{cleanupLoading ? 'Анализ...' : 'Навести порядок'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={openCreateModal}
            className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 active:scale-[0.99] transition-all whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4 shrink-0" />
            <span>Добавить продукт</span>
          </button>
        </div>
      </div>

      {cleanupBanner && (
        <div
          className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-xs sm:text-sm font-medium ${
            cleanupBanner.type === 'success'
              ? 'bg-teal-50 border-teal-200 text-teal-900'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {cleanupBanner.type === 'success' && <Check className="w-4 h-4 text-teal-700 shrink-0" />}
            <span>{cleanupBanner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setCleanupBanner(null)}
            aria-label="Скрыть уведомление"
            className="p-1 rounded-lg hover:bg-black/5 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Search and Category Filter */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-3 sm:p-4 space-y-3">
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Поиск продукта или поставщика..."
              className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/60 pl-10 pr-4 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/15"
            />
          </div>

          <button
            type="button"
            onClick={toggleTopSearchLookup}
            className={`min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border px-4 py-2 text-xs sm:text-sm font-semibold transition-all whitespace-nowrap shrink-0 cursor-pointer ${
              expandedLookupId === 'top-search'
                ? 'border-teal-700 bg-teal-700 text-white'
                : 'border-teal-200 bg-teal-50/70 text-teal-800 hover:bg-teal-100/80 active:scale-[0.99]'
            }`}
          >
            <Globe className="w-4 h-4 shrink-0" />
            <span>{search.trim() ? `«${search.trim()} купить в Иркутске»` : 'Поиск в Иркутске'}</span>
          </button>
        </div>

        {expandedLookupId === 'top-search' && (
          <InlineLookupPanel
            query={lookupQuery}
            baseProductName={search.trim() || 'Продукты'}
            onSearch={(q) => void runWebLookup(q, lookupUnit, 'top-search')}
            loading={lookupLoading}
            error={lookupError}
            data={lookupData}
            onClose={closeLookup}
          />
        )}

        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {(['Все', ...CATEGORIES] as const).map((cat) => {
            const active = selectedCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70 hover:text-slate-900'
                }`}
              >
                {cat}
              </button>
            );
          })}
        </div>
      </div>

      {/* Product Rows */}
      <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden">
        {filteredProducts.length === 0 ? (
          <div className="p-8 text-center space-y-3">
            <div>
              <p className="text-sm font-medium text-slate-700">Ничего не найдено</p>
              <p className="text-xs text-slate-500 mt-1">
                Измените фильтр, добавьте новый продукт или найдите сведения о нём в интернете.
              </p>
            </div>
            {search.trim().length > 0 && (
              <button
                type="button"
                onClick={() => void runWebLookup(search.trim(), 'кг', 'top-search')}
                className="min-h-[42px] inline-flex items-center justify-center gap-2 rounded-xl border border-teal-200 bg-teal-50 px-4 py-2 text-xs font-semibold text-teal-800 hover:bg-teal-100 cursor-pointer"
              >
                <Globe className="w-4 h-4 shrink-0" />
                <span>Найти «{search.trim()} купить в Иркутске»</span>
              </button>
            )}
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {filteredProducts.map((product) => {
              const history = product.priceHistory ?? [];
              const prevEntry = history.length >= 2 ? history[history.length - 2] : null;
              const diff = prevEntry ? roundMoney(product.price - prevEntry.price) : 0;
              const isDeleting = confirmDeleteId === product.id;

              return (
                <li key={product.id} className="px-4 py-3.5 hover:bg-slate-50/70 transition-colors">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-sm sm:text-[15px] font-semibold text-slate-900 truncate">
                        {product.name}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-slate-500">
                        <span>{product.category}</span>
                        <span aria-hidden="true">·</span>
                        <span>за 1 {product.unit}</span>
                        {product.lastSupplier && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="truncate max-w-[160px]">{product.lastSupplier}</span>
                          </>
                        )}
                      </div>
                      {product.aliases && product.aliases.length > 0 && (
                        <div className="mt-0.5 text-[11px] text-slate-400 truncate">
                          В накладных: {product.aliases.join(', ')}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <div className="text-right mr-1">
                        <div className="font-num text-sm sm:text-base font-bold text-slate-900">
                          {formatUnitPriceRub(product.price, product.unit)}
                        </div>
                        {diff !== 0 && (
                          <div
                            className={`inline-flex items-center gap-0.5 text-[11px] font-num font-medium ${
                              diff > 0 ? 'text-amber-700' : 'text-teal-700'
                            }`}
                          >
                            {diff > 0 ? (
                              <ArrowUpRight className="w-3 h-3" />
                            ) : (
                              <ArrowDownRight className="w-3 h-3" />
                            )}
                            <span>{diff > 0 ? `+${diff}` : diff} ₽</span>
                          </div>
                        )}
                      </div>

                      {isDeleting ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              onDeleteProduct(product.id);
                              setConfirmDeleteId(null);
                            }}
                            className="min-h-[40px] px-2.5 rounded-lg bg-rose-600 text-xs font-semibold text-white hover:bg-rose-700 cursor-pointer whitespace-nowrap"
                          >
                            Удалить
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="min-h-[40px] px-2.5 rounded-lg bg-slate-100 text-xs font-semibold text-slate-700 hover:bg-slate-200 cursor-pointer whitespace-nowrap"
                          >
                            Отмена
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center">
                          <button
                            type="button"
                            onClick={() => toggleProductLookup(product)}
                            aria-label={`Найти «${product.name} купить в Иркутске»`}
                            title={`Поиск «${product.name} купить в Иркутске» на Авито, Яндекс, 2ГИС, Купер`}
                            className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl cursor-pointer transition-colors ${
                              expandedLookupId === product.id
                                ? 'bg-teal-700 text-white shadow-xs'
                                : 'text-teal-700 hover:bg-teal-50'
                            }`}
                          >
                            <Globe className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(product)}
                            aria-label={`Редактировать ${product.name}`}
                            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(product.id)}
                            aria-label={`Удалить ${product.name}`}
                            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {expandedLookupId === product.id && (
                    <InlineLookupPanel
                      query={lookupQuery}
                      baseProductName={product.name}
                      onSearch={(q) => void runWebLookup(q, product.unit, product.id)}
                      loading={lookupLoading}
                      error={lookupError}
                      data={lookupData}
                      onClose={closeLookup}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Add / Edit Bottom Sheet (Mobile) & Centered Dialog (Desktop) */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 backdrop-blur-xs">
          <div className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl bg-white p-5 sm:p-6 shadow-xl border border-slate-200 max-h-[90vh] overflow-y-auto">
            <div className="w-10 h-1.5 bg-slate-200 rounded-full mx-auto mb-3 sm:hidden" />
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold text-slate-900">
                {editingProduct ? 'Редактировать позицию' : 'Новый продукт'}
              </h2>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                aria-label="Закрыть"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Наименование продукта
                </label>
                <input
                  type="text"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="Например: Филе индейки"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3.5 text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/15"
                  required
                />
                {formName.trim().length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      if (expandedLookupId === 'modal-form') {
                        setExpandedLookupId(null);
                      } else {
                        void runWebLookup(formName.trim(), formUnit, 'modal-form');
                      }
                    }}
                    className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-teal-700 hover:text-teal-800 cursor-pointer"
                  >
                    <Globe className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {expandedLookupId === 'modal-form'
                        ? 'Скрыть цены в Иркутске'
                        : `Найти «${formName.trim()} купить в Иркутске»`}
                    </span>
                  </button>
                )}
                {expandedLookupId === 'modal-form' && (
                  <InlineLookupPanel
                    query={lookupQuery}
                    baseProductName={formName.trim()}
                    onSearch={(q) => void runWebLookup(q, formUnit, 'modal-form')}
                    loading={lookupLoading}
                    error={lookupError}
                    data={lookupData}
                    onClose={() => setExpandedLookupId(null)}
                  />
                )}
                {editingProduct &&
                  formName.trim().length > 0 &&
                  formName.trim().toLowerCase() !== editingProduct.name.toLowerCase() && (
                    <label className="mt-2 flex items-start gap-2 text-xs text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={keepOldNameAlias}
                        onChange={(e) => setKeepOldNameAlias(e.target.checked)}
                        className="mt-0.5 w-4 h-4 accent-teal-700 rounded shrink-0"
                      />
                      <span>
                        Запомнить прежнее название «{editingProduct.name}» для автообновления цены по накладным
                      </span>
                    </label>
                  )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Цена за ед. (₽)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={formPrice}
                    onChange={(e) => {
                      const raw = e.target.value;
                      const maxDec = formUnit === 'г' || formUnit === 'мл' ? 4 : 2;
                      const pat = new RegExp(`^\\d*[.,]?\\d{0,${maxDec}}$`);
                      if (raw === '' || pat.test(raw)) {
                        setFormPrice(raw);
                      }
                    }}
                    placeholder={formUnit === 'г' || formUnit === 'мл' ? '0.0000' : '0.00'}
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3.5 font-num text-sm font-semibold text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/15"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Единица измерения
                  </label>
                  <select
                    value={formUnit}
                    onChange={(e) => setFormUnit(e.target.value as UnitType)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/15"
                  >
                    {UNITS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {editingProduct &&
                (editingProduct.unit === 'шт' || editingProduct.unit === 'уп') &&
                (formUnit === 'кг' || formUnit === 'л') && (
                  <div className="rounded-xl border border-teal-200 bg-teal-50/60 p-3 space-y-2 text-xs">
                    <div className="font-semibold text-teal-900">
                      Пересчитать цену из {formatRub(editingProduct.price)} / {editingProduct.unit} в ₽ / {formUnit}
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-slate-600">
                        Вес 1 {editingProduct.unit} ({formUnit === 'л' ? 'мл' : 'г'}):
                      </span>
                      <input
                        type="number"
                        min="1"
                        step="1"
                        inputMode="numeric"
                        placeholder="Напр. 400"
                        value={formPackWeight}
                        onChange={(e) => setFormPackWeight(e.target.value)}
                        className="w-24 min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 font-num text-xs font-semibold text-slate-900"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const g = parseFloat(formPackWeight.replace(',', '.'));
                          if (Number.isFinite(g) && g > 0) {
                            const converted = roundMoney((editingProduct.price * 1000) / g);
                            setFormPrice(String(converted));
                          }
                        }}
                        className="min-h-[36px] px-3 rounded-lg bg-teal-700 text-xs font-semibold text-white hover:bg-teal-800 cursor-pointer"
                      >
                        Пересчитать цену
                      </button>
                    </div>
                  </div>
                )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Категория
                </label>
                <select
                  value={formCategory}
                  onChange={(e) => setFormCategory(e.target.value as CategoryType)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/15"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Варианты названий в накладных (для OCR)
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newAliasInput}
                    onChange={(e) => setNewAliasInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddAlias();
                      }
                    }}
                    placeholder="Например: Филе кур. охл. б/к"
                    className="flex-1 min-h-[42px] rounded-xl border border-slate-200 px-3 text-xs sm:text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddAlias}
                    className="min-h-[42px] px-3 rounded-xl bg-slate-100 text-xs font-semibold text-slate-700 hover:bg-slate-200 cursor-pointer whitespace-nowrap"
                  >
                    Добавить
                  </button>
                </div>
                {formAliases.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {formAliases.map((alias) => (
                      <div
                        key={alias}
                        className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 border border-slate-200/80 px-2.5 py-1.5 text-xs text-slate-700"
                      >
                        <span className="truncate">{alias}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setFormAliases((prev) => prev.filter((item) => item !== alias))
                          }
                          aria-label={`Удалить вариант ${alias}`}
                          className="text-slate-400 hover:text-rose-600 p-1 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Поставщик (необязательно)
                </label>
                <input
                  type="text"
                  value={formSupplier}
                  onChange={(e) => setFormSupplier(e.target.value)}
                  placeholder="Например: ООО «АгроПродукт»"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3.5 text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/15"
                />
              </div>

              {editingProduct && editingProduct.priceHistory.length > 0 && (
                <div className="pt-2 border-t border-slate-100">
                  <div className="text-xs font-semibold text-slate-700 mb-2">История изменений цены</div>
                  <div className="space-y-1.5 max-h-28 overflow-y-auto text-xs text-slate-600">
                    {[...editingProduct.priceHistory].reverse().slice(0, 5).map((entry, idx) => (
                      <div key={idx} className="flex items-center justify-between">
                        <span>
                          {formatDateTimeRu(entry.date)} · {entry.source === 'ocr' ? 'OCR накладной' : 'Вручную'}
                        </span>
                        <span className="font-num font-semibold text-slate-900">{formatRub(entry.price)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {formError && (
                <div className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs font-medium text-rose-700">
                  {formError}
                </div>
              )}

              <div className="flex items-center gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="flex-1 min-h-[46px] rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Отмена
                </button>
                <button
                  type="submit"
                  className="flex-1 min-h-[46px] rounded-xl bg-teal-700 text-sm font-semibold text-white hover:bg-teal-800 cursor-pointer"
                >
                  {editingProduct ? 'Сохранить' : 'Добавить'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* AI Catalog Cleanup Review Modal */}
      {isCleanupModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/55 backdrop-blur-xs">
          <div className="w-full sm:max-w-2xl rounded-t-3xl sm:rounded-2xl bg-white p-5 sm:p-6 shadow-xl border border-slate-200 max-h-[90vh] flex flex-col">
            <div className="w-10 h-1.5 bg-slate-200 rounded-full mx-auto mb-3 sm:hidden shrink-0" />

            <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-100 shrink-0">
              <div>
                <div className="flex items-center gap-2">
                  <Sparkles className="w-5 h-5 text-amber-600 shrink-0" />
                  <h2 className="text-lg font-bold text-slate-900">Умный порядок в справочнике</h2>
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  Отметьте нужные изменения. При объединении оба названия поставщиков сохраняются как варианты для будущих накладных.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsCleanupModalOpen(false)}
                aria-label="Закрыть"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="overflow-y-auto py-4 space-y-5 flex-1">
              {cleanupMerges.length > 0 && (
                <section className="space-y-2.5">
                  <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-slate-600">
                    <Layers className="w-4 h-4 text-amber-600" />
                    <span>Объединение дублей ({cleanupMerges.filter((g) => g.selected).length} из {cleanupMerges.length})</span>
                  </div>

                  <div className="space-y-3">
                    {cleanupMerges.map((group, idx) => {
                      const keepProd = productLookupMap.get(group.keepId);
                      const mergeProds = group.mergeIds
                        .map((id) => productLookupMap.get(id))
                        .filter((p): p is Product => Boolean(p));
                      const combinedNames = [
                        ...(keepProd ? [keepProd.name, ...(keepProd.aliases ?? [])] : []),
                        ...mergeProds.flatMap((p) => [p.name, ...(p.aliases ?? [])]),
                      ];
                      const uniqueNames = Array.from(new Set(combinedNames.map((n) => n.trim()).filter(Boolean)));

                      return (
                        <div
                          key={group.keepId}
                          className={`rounded-2xl border p-3.5 transition-colors space-y-2.5 ${
                            group.selected
                              ? 'border-amber-300 bg-amber-50/40'
                              : 'border-slate-200 bg-slate-50/50 opacity-70'
                          }`}
                        >
                          <label className="flex items-start gap-2.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={group.selected}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setCleanupMerges((prev) =>
                                  prev.map((item, i) => (i === idx ? { ...item, selected: checked } : item))
                                );
                              }}
                              className="mt-1 w-4 h-4 accent-teal-700 rounded shrink-0"
                            />
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="text-xs font-semibold text-slate-900">
                                {uniqueNames.map((n) => `«${n}»`).join(' + ')}
                              </div>
                              {group.reason && (
                                <div className="text-[11px] text-slate-600">{group.reason}</div>
                              )}
                            </div>
                          </label>

                          {group.selected && (
                            <div className="pl-6 grid grid-cols-1 sm:grid-cols-3 gap-2">
                              <div className="sm:col-span-2">
                                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                                  Итоговое название в базе
                                </label>
                                <input
                                  type="text"
                                  value={group.canonicalName}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setCleanupMerges((prev) =>
                                      prev.map((item, i) => (i === idx ? { ...item, canonicalName: val } : item))
                                    );
                                  }}
                                  className="w-full min-h-[38px] rounded-xl border border-slate-200 bg-white px-3 text-xs sm:text-sm font-semibold text-slate-900 focus:border-teal-600 focus:outline-none"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                                  Категория
                                </label>
                                <select
                                  value={group.category}
                                  onChange={(e) => {
                                    const cat = e.target.value as CategoryType;
                                    setCleanupMerges((prev) =>
                                      prev.map((item, i) => (i === idx ? { ...item, category: cat } : item))
                                    );
                                  }}
                                  className="w-full min-h-[38px] rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-900 focus:border-teal-600 focus:outline-none"
                                >
                                  {CATEGORIES.map((c) => (
                                    <option key={c} value={c}>
                                      {c}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {cleanupCategories.length > 0 && (
                <section className="space-y-2.5">
                  <div className="text-xs font-bold uppercase tracking-wide text-slate-600">
                    Уточнение категорий ({cleanupCategories.filter((c) => c.selected).length} из {cleanupCategories.length})
                  </div>

                  <div className="divide-y divide-slate-100 rounded-2xl border border-slate-200 overflow-hidden">
                    {cleanupCategories.map((item, idx) => (
                      <div
                        key={item.id}
                        className={`px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                          item.selected ? 'bg-white' : 'bg-slate-50 opacity-65'
                        }`}
                      >
                        <label className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={item.selected}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setCleanupCategories((prev) =>
                                prev.map((c, i) => (i === idx ? { ...c, selected: checked } : c))
                              );
                            }}
                            className="w-4 h-4 accent-teal-700 rounded shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="text-xs sm:text-sm font-semibold text-slate-900 truncate">
                              {item.name}
                            </div>
                            <div className="flex items-center gap-1.5 text-[11px] text-slate-500 mt-0.5">
                              <span>{item.oldCategory}</span>
                              <ArrowRight className="w-3 h-3 text-slate-400 shrink-0" />
                              <span className="font-semibold text-teal-700">{item.newCategory}</span>
                            </div>
                          </div>
                        </label>

                        <select
                          value={item.newCategory}
                          disabled={!item.selected}
                          onChange={(e) => {
                            const cat = e.target.value as CategoryType;
                            setCleanupCategories((prev) =>
                              prev.map((c, i) => (i === idx ? { ...c, newCategory: cat } : c))
                            );
                          }}
                          className="min-h-[36px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-900 focus:border-teal-600 focus:outline-none disabled:bg-slate-100"
                        >
                          {CATEGORIES.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>

            <div className="flex items-center gap-2.5 pt-3 border-t border-slate-100 shrink-0">
              <button
                type="button"
                onClick={() => setIsCleanupModalOpen(false)}
                className="flex-1 min-h-[46px] rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={handleConfirmCleanup}
                disabled={
                  cleanupMerges.every((g) => !g.selected || !g.canonicalName.trim()) &&
                  cleanupCategories.every((c) => !c.selected || c.newCategory === c.oldCategory)
                }
                className="flex-1 min-h-[46px] rounded-xl bg-teal-700 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                Применить выбранное
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
