import React, { useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  Copy,
  Edit3,
  Minus,
  Plus,
  Scale,
  Search,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { CATEGORIES, UNITS } from '../lib/storage';
import {
  extractPackWeightFromName,
  formatDateLongRu,
  formatDateShortRu,
  formatQty,
  formatRub,
  formatTimeRu,
  getTodayDateKey,
  roundMoney,
  roundQty,
} from '../lib/utils';
import type { CategoryType, Product, UnitType, WriteOff, WriteOffItem, WriteOffRequest } from '../types';

export interface DraftLine {
  key: string;
  productId: string;
  productName: string;
  unit: UnitType;
  category: CategoryType;
  quantity: number;
  unitPrice: number;
  packGrams?: number;
  sourcePieceUnit?: 'шт' | 'уп';
  sourcePiecePrice?: number;
  calcOpen?: boolean;
  calcWeight?: string;
  calcWeightUnit?: 'г' | 'мл' | 'кг' | 'л';
}

const PACK_WEIGHTS_STORAGE_KEY = 'smorrik_pack_weights_v1';

function loadSavedPackWeights(): Record<string, number> {
  try {
    const raw = localStorage.getItem(PACK_WEIGHTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, number | { grams?: number }>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        out[k] = v;
      } else if (v && typeof v === 'object' && typeof v.grams === 'number' && v.grams > 0) {
        out[k] = v.grams;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function savePackWeightEntry(map: Record<string, number>): void {
  try {
    localStorage.setItem(PACK_WEIGHTS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

function isSmallUnit(unit: UnitType): boolean {
  return unit === 'г' || unit === 'мл';
}

function roundUnitPrice(val: number, unit: UnitType): number {
  if (!Number.isFinite(val) || val < 0) return 0;
  if (isSmallUnit(unit)) {
    return Math.round(val * 10000) / 10000;
  }
  return roundMoney(val);
}

function formatUnitPriceRub(price: number, unit: UnitType): string {
  const safe = Number.isFinite(price) ? price : 0;
  const maxDigits = isSmallUnit(unit) ? 4 : 2;
  return (
    new Intl.NumberFormat('ru-RU', {
      minimumFractionDigits: safe % 1 === 0 ? 0 : Math.min(2, maxDigits),
      maximumFractionDigits: maxDigits,
    }).format(safe) + ' ₽'
  );
}

function parseDecimalInput(raw: string, decimals = 3): number {
  const normalized = raw.replace(',', '.').trim();
  if (!normalized || normalized === '.') return 0;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  const factor = Math.pow(10, decimals);
  return Math.round(parsed * factor) / factor;
}

interface DecimalInputProps {
  value: number;
  onChange: (next: number) => void;
  ariaLabel: string;
  decimals?: number;
  placeholder?: string;
  className?: string;
}

const DecimalInput: React.FC<DecimalInputProps> = ({
  value,
  onChange,
  ariaLabel,
  decimals = 3,
  placeholder,
  className = 'w-20 text-center bg-transparent font-num text-sm font-bold text-slate-900 placeholder:text-slate-300 focus:outline-none',
}) => {
  const [text, setText] = useState<string>(() => (value === 0 ? '' : String(value)));
  const [focused, setFocused] = useState(false);
  const textRef = useRef(text);
  textRef.current = text;

  React.useEffect(() => {
    if (!focused && parseDecimalInput(textRef.current, decimals) !== value) {
      setText(value === 0 ? '' : String(value));
    }
  }, [value, decimals, focused]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    const pattern = new RegExp(`^\\d*[.,]?\\d{0,${decimals}}$`);
    if (raw === '' || pattern.test(raw)) {
      setText(raw);
      onChange(parseDecimalInput(raw, decimals));
    }
  };

  const handleBlur = () => {
    setFocused(false);
    setText(value === 0 ? '' : String(value));
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={ariaLabel}
      placeholder={placeholder ?? (decimals <= 2 ? '0' : '0.000')}
      value={text}
      onFocus={() => setFocused(true)}
      onChange={handleChange}
      onBlur={handleBlur}
      className={className}
    />
  );
};

interface WriteOffViewProps {
  products: Product[];
  writeOffs: WriteOff[];
  requests?: WriteOffRequest[];
  isStaff?: boolean;
  currentUserId?: string;
  currentUserName?: string;
  draftLines: DraftLine[];
  setDraftLines: React.Dispatch<React.SetStateAction<DraftLine[]>>;
  onSaveWriteOff: (doc: {
    dateKey: string;
    staffCount: number;
    comment: string;
    items: WriteOffItem[];
    totalAmount: number;
  }) => Promise<{ ok: boolean; error?: string } | void> | void;
  onUpdateWriteOff?: (
    id: string,
    doc: {
      dateKey: string;
      staffCount: number;
      comment: string;
      items: WriteOffItem[];
      totalAmount: number;
    }
  ) => Promise<{ ok: boolean; error?: string } | void> | { ok: boolean; error?: string } | void;
  onDeleteWriteOff: (id: string) => void;
  onQuickAddCatalogProduct: (item: {
    name: string;
    unit: UnitType;
    category: CategoryType;
    price: number;
  }) => Product;
}

export const WriteOffView: React.FC<WriteOffViewProps> = ({
  products,
  writeOffs,
  requests = [],
  isStaff = false,
  currentUserId,
  currentUserName,
  draftLines,
  setDraftLines,
  onSaveWriteOff,
  onUpdateWriteOff,
  onDeleteWriteOff,
  onQuickAddCatalogProduct,
}) => {
  const todayKey = getTodayDateKey();
  const [writeOffDate, setWriteOffDate] = useState<string>(todayKey);
  const [historyDate, setHistoryDate] = useState<string>(todayKey);
  const [staffCount, setStaffCount] = useState<number>(12);
  const [comment, setComment] = useState('');
  const [editingWriteOffId, setEditingWriteOffId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'Все' | CategoryType>('Все');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Quick ad-hoc item modal state
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customQty, setCustomQty] = useState('1');
  const [customUnit, setCustomUnit] = useState<UnitType>('кг');
  const [customPrice, setCustomPrice] = useState('');
  const [customCategory, setCustomCategory] = useState<CategoryType>('Прочее');
  const [saveToCatalog, setSaveToCatalog] = useState(true);
  const [savedPackWeights, setSavedPackWeights] = useState<Record<string, number>>(
    loadSavedPackWeights
  );

  const filteredCatalog = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products
      .filter((p) => (categoryFilter === 'Все' ? true : p.category === categoryFilter))
      .filter((p) => (q ? p.name.toLowerCase().includes(q) : true))
      .sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }, [products, search, categoryFilter]);

  const draftTotals = useMemo(() => {
    const validLines = draftLines.filter((l) => l.quantity > 0 && l.productName.trim().length > 0);
    const totalAmount = roundMoney(
      validLines.reduce((sum, l) => sum + roundMoney(l.quantity * l.unitPrice), 0)
    );
    const perPerson = staffCount > 0 ? roundMoney(totalAmount / staffCount) : 0;
    return {
      count: validLines.length,
      totalAmount,
      perPerson,
    };
  }, [draftLines, staffCount]);

  // Group write-offs by dateKey for fast lookup & quick-date scroller
  const writeOffsByDate = useMemo(() => {
    const map = new Map<string, WriteOff[]>();
    for (const doc of writeOffs) {
      const key = doc.dateKey || todayKey;
      const list = map.get(key) ?? [];
      list.push(doc);
      map.set(key, list);
    }
    return map;
  }, [writeOffs, todayKey]);

  // Build quick-select dates: always include today, historyDate, plus recent dates with entries
  const quickDates = useMemo(() => {
    const totalsByDate = new Map<string, number>();
    for (const [date, docs] of writeOffsByDate.entries()) {
      totalsByDate.set(
        date,
        roundMoney(docs.reduce((sum, d) => sum + d.totalAmount, 0))
      );
    }

    const unique = new Set<string>([todayKey, historyDate, ...totalsByDate.keys()]);
    return Array.from(unique)
      .sort((a, b) => b.localeCompare(a))
      .slice(0, 14)
      .map((dateKey) => ({
        dateKey,
        total: totalsByDate.get(dateKey) ?? 0,
        hasRecords: (writeOffsByDate.get(dateKey)?.length ?? 0) > 0,
      }));
  }, [writeOffsByDate, todayKey, historyDate]);

  const selectedDayDocs = useMemo(() => {
    return writeOffsByDate.get(historyDate) ?? [];
  }, [writeOffsByDate, historyDate]);

  const selectedDaySummary = useMemo(() => {
    const totalCost = roundMoney(
      selectedDayDocs.reduce((sum, d) => sum + d.totalAmount, 0)
    );
    const totalStaff = selectedDayDocs.reduce((sum, d) => sum + (d.staffCount || 0), 0);
    const perPerson = totalStaff > 0 ? roundMoney(totalCost / totalStaff) : 0;
    return {
      totalCost,
      totalStaff,
      perPerson,
      count: selectedDayDocs.length,
    };
  }, [selectedDayDocs]);

  const todayStats = useMemo(() => {
    const todayDocs = writeOffsByDate.get(todayKey) ?? [];
    const total = roundMoney(todayDocs.reduce((sum, w) => sum + w.totalAmount, 0));
    return {
      docsCount: todayDocs.length,
      total,
    };
  }, [writeOffsByDate, todayKey]);

  const resolveKnownPackGrams = (productId: string, productName: string, current?: number): number | null => {
    if (current && current > 0) return current;
    const saved = savedPackWeights[productId];
    if (saved && saved > 0) return saved;
    const fromName = extractPackWeightFromName(productName);
    return fromName && fromName.gramsOrMl > 0 ? fromName.gramsOrMl : null;
  };

  const handleAddFromCatalog = (product: Product) => {
    const knownGrams = resolveKnownPackGrams(product.id, product.name);
    setDraftLines((prev) => {
      const existingIdx = prev.findIndex((l) => l.productId === product.id);
      if (existingIdx >= 0) {
        return prev.map((l, idx) =>
          idx === existingIdx ? { ...l, quantity: roundQty(l.quantity + 1) } : l
        );
      }

      return [
        ...prev,
        {
          key: `${product.id}-${Date.now()}`,
          productId: product.id,
          productName: product.name,
          unit: product.unit,
          category: product.category,
          quantity: 1,
          unitPrice: product.price,
          packGrams: knownGrams ?? undefined,
          sourcePieceUnit:
            product.unit === 'шт' || product.unit === 'уп' ? product.unit : undefined,
          sourcePiecePrice:
            product.unit === 'шт' || product.unit === 'уп' ? product.price : undefined,
        },
      ];
    });
  };

  const updateLine = (key: string, patch: Partial<DraftLine>) => {
    setDraftLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  const updateLineQuantity = (key: string, nextQty: number) => {
    const safe = Number.isFinite(nextQty) ? Math.max(0, roundQty(nextQty)) : 0;
    updateLine(key, { quantity: safe });
  };

  const handleChangeLineUnit = (line: DraftLine, nextUnit: UnitType) => {
    const prevUnit = line.unit;
    if (nextUnit === prevUnit) return;

    const prevIsLarge = prevUnit === 'кг' || prevUnit === 'л';
    const prevIsSmall = prevUnit === 'г' || prevUnit === 'мл';
    const prevIsPiece = prevUnit === 'шт' || prevUnit === 'уп';
    const nextIsLarge = nextUnit === 'кг' || nextUnit === 'л';
    const nextIsSmall = nextUnit === 'г' || nextUnit === 'мл';
    const nextIsPiece = nextUnit === 'шт' || nextUnit === 'уп';

    // 1. Large weight/volume -> small (кг -> г, л -> мл)
    if (prevIsLarge && nextIsSmall) {
      updateLine(line.key, {
        unit: nextUnit,
        unitPrice: roundUnitPrice(line.unitPrice / 1000, nextUnit),
        calcOpen: false,
      });
      return;
    }

    // 2. Small weight/volume -> large (г -> кг, мл -> л)
    if (prevIsSmall && nextIsLarge) {
      updateLine(line.key, {
        unit: nextUnit,
        unitPrice: roundUnitPrice(line.unitPrice * 1000, nextUnit),
        calcOpen: false,
      });
      return;
    }

    // 3. Piece/pack (шт/уп) -> grams/ml/kg/l
    if (prevIsPiece && (nextIsSmall || nextIsLarge)) {
      const piecePrice =
        line.sourcePieceUnit === prevUnit && line.sourcePiecePrice !== undefined
          ? line.sourcePiecePrice
          : line.unitPrice;
      const grams = resolveKnownPackGrams(line.productId, line.productName, line.packGrams);

      if (grams && grams > 0) {
        const nextPrice = nextIsSmall
          ? roundUnitPrice(piecePrice / grams, nextUnit)
          : roundUnitPrice((piecePrice * 1000) / grams, nextUnit);
        updateLine(line.key, {
          unit: nextUnit,
          unitPrice: nextPrice,
          packGrams: grams,
          sourcePieceUnit: prevUnit,
          sourcePiecePrice: piecePrice,
          calcOpen: false,
        });
        return;
      }

      // Pack weight unknown -> for staff do not allow arbitrary weight/price override
      if (isStaff) {
        return;
      }

      // Pack weight unknown -> open inline prompt so admin can enter pack weight once
      updateLine(line.key, {
        unit: nextUnit,
        sourcePieceUnit: prevUnit,
        sourcePiecePrice: piecePrice,
        calcOpen: true,
        calcWeight: '',
        calcWeightUnit: nextUnit === 'л' || nextUnit === 'мл' ? 'мл' : 'г',
      });
      return;
    }

    // 4. Weight/volume -> piece/pack (г/кг -> шт/уп)
    if ((prevIsSmall || prevIsLarge) && nextIsPiece) {
      if (line.sourcePieceUnit === nextUnit && line.sourcePiecePrice !== undefined) {
        updateLine(line.key, {
          unit: nextUnit,
          unitPrice: line.sourcePiecePrice,
          calcOpen: false,
        });
        return;
      }
      const grams = resolveKnownPackGrams(line.productId, line.productName, line.packGrams);
      if (grams && grams > 0) {
        const restoredPiecePrice = prevIsSmall
          ? roundMoney(line.unitPrice * grams)
          : roundMoney((line.unitPrice * grams) / 1000);
        updateLine(line.key, {
          unit: nextUnit,
          unitPrice: restoredPiecePrice,
          sourcePieceUnit: nextUnit,
          sourcePiecePrice: restoredPiecePrice,
          calcOpen: false,
        });
        return;
      }
    }

    updateLine(line.key, { unit: nextUnit, calcOpen: false });
  };

  const removeLine = (key: string) => {
    setDraftLines((prev) => prev.filter((l) => l.key !== key));
  };

  const handleAddBlankLine = () => {
    setDraftLines((prev) => [
      ...prev,
      {
        key: `adhoc-${Date.now()}-${prev.length}`,
        productId: `adhoc-${Date.now()}-${prev.length}`,
        productName: '',
        unit: 'кг',
        category: 'Прочее',
        quantity: 1,
        unitPrice: 0,
      },
    ]);
  };

  const handleApplyWeightCalc = (line: DraftLine) => {
    const raw = parseFloat((line.calcWeight ?? '').replace(',', '.'));
    if (!Number.isFinite(raw) || raw <= 0) return;

    const wUnit = line.calcWeightUnit ?? 'г';
    const gramsOrMl =
      wUnit === 'кг' || wUnit === 'л' ? Math.round(raw * 1000) : Math.round(raw);
    if (gramsOrMl <= 0) return;

    // Remember pack weight for this product for future instant gram conversion
    if (!line.productId.startsWith('adhoc-')) {
      const nextMap = { ...savedPackWeights, [line.productId]: gramsOrMl };
      setSavedPackWeights(nextMap);
      savePackWeightEntry(nextMap);
    }

    const piecePrice =
      line.sourcePiecePrice !== undefined &&
      (line.unit === 'г' || line.unit === 'мл' || line.unit === 'кг' || line.unit === 'л')
        ? line.sourcePiecePrice
        : line.unitPrice;

    const targetUnit: UnitType = wUnit;
    const isTargetSmall = targetUnit === 'г' || targetUnit === 'мл';
    const nextPrice = isTargetSmall
      ? roundUnitPrice(piecePrice / gramsOrMl, targetUnit)
      : roundUnitPrice((piecePrice * 1000) / gramsOrMl, targetUnit);

    updateLine(line.key, {
      unit: targetUnit,
      unitPrice: nextPrice,
      packGrams: gramsOrMl,
      sourcePieceUnit:
        line.sourcePieceUnit ??
        (line.unit === 'шт' || line.unit === 'уп' ? line.unit : 'шт'),
      sourcePiecePrice: piecePrice,
      calcOpen: false,
    });
  };

  const handleAddCustomItem = (e: React.FormEvent) => {
    e.preventDefault();
    const name = customName.trim();
    const qty = Number(customQty.replace(',', '.'));
    const price = Number(customPrice.replace(',', '.'));
    if (!name || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price) || price < 0) {
      return;
    }

    const cleanUnitPrice = roundUnitPrice(price, customUnit);
    let productId = `adhoc-${Date.now()}`;
    if (saveToCatalog && !isStaff) {
      const created = onQuickAddCatalogProduct({
        name,
        unit: customUnit,
        category: customCategory,
        price: cleanUnitPrice,
      });
      productId = created.id;
    }

    const knownGrams = resolveKnownPackGrams(productId, name);
    setDraftLines((prev) => [
      ...prev,
      {
        key: `${productId}-${Date.now()}`,
        productId,
        productName: name,
        unit: customUnit,
        category: customCategory,
        quantity: roundQty(qty),
        unitPrice: cleanUnitPrice,
        packGrams: knownGrams ?? undefined,
        sourcePieceUnit:
          customUnit === 'шт' || customUnit === 'уп' ? customUnit : undefined,
        sourcePiecePrice:
          customUnit === 'шт' || customUnit === 'уп' ? cleanUnitPrice : undefined,
      },
    ]);

    setCustomName('');
    setCustomQty('1');
    setCustomPrice('');
    setShowCustomForm(false);
  };

  const handleCancelEdit = () => {
    setEditingWriteOffId(null);
    setDraftLines([]);
    setComment('');
    setWriteOffDate(todayKey);
  };

  const handleStartEditWriteOff = (doc: WriteOff) => {
    setEditingWriteOffId(doc.id);
    setWriteOffDate(doc.dateKey || todayKey);
    setStaffCount(doc.staffCount || 12);
    setComment(doc.comment || '');
    const prodById = new Map(products.map((p) => [p.id, p]));
    setDraftLines(
      doc.items.map((item, idx) => {
        const prod = prodById.get(item.productId);
        const knownGrams = resolveKnownPackGrams(item.productId, item.productName);
        return {
          key: `${item.productId}-${Date.now()}-${idx}`,
          productId: item.productId,
          productName: item.productName,
          unit: item.unit,
          category: item.category,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          packGrams: knownGrams ?? undefined,
          sourcePieceUnit:
            prod && (prod.unit === 'шт' || prod.unit === 'уп') ? prod.unit : undefined,
          sourcePiecePrice:
            prod && (prod.unit === 'шт' || prod.unit === 'уп') ? prod.price : undefined,
        };
      })
    );
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleCommitWriteOff = async () => {
    const validItems: WriteOffItem[] = draftLines
      .filter((l) => l.quantity > 0 && l.productName.trim().length > 0)
      .map((l) => ({
        productId: l.productId,
        productName: l.productName.trim(),
        unit: l.unit,
        category: l.category,
        quantity: roundQty(l.quantity),
        unitPrice: roundUnitPrice(l.unitPrice, l.unit),
        total: roundMoney(l.quantity * l.unitPrice),
      }));

    if (validItems.length === 0 || isSubmitting) return;

    const totalAmount = roundMoney(validItems.reduce((sum, i) => sum + i.total, 0));
    const chosenDate = writeOffDate || todayKey;
    const payload = {
      dateKey: chosenDate,
      staffCount: Math.max(1, staffCount),
      comment: comment.trim(),
      items: validItems,
      totalAmount,
    };

    setSubmitError(null);
    setIsSubmitting(true);
    try {
      const wasEditing = editingWriteOffId;
      const res =
        wasEditing && onUpdateWriteOff
          ? await onUpdateWriteOff(wasEditing, payload)
          : await onSaveWriteOff(payload);

      if (res && res.ok === false) {
        setSubmitError(res.error || 'Не удалось сохранить. Проверьте соединение.');
        return;
      }

      setHistoryDate(chosenDate);
      setEditingWriteOffId(null);
      setDraftLines([]);
      setComment('');
      setSavedNotice(
        wasEditing
          ? `Списание за ${formatDateShortRu(chosenDate)} обновлено (${formatRub(totalAmount)}).`
          : isStaff
            ? `Заявка за ${formatDateShortRu(chosenDate)} на сумму ${formatRub(totalAmount)} отправлена администратору на подтверждение.`
            : `Списание за ${formatDateShortRu(chosenDate)} на сумму ${formatRub(totalAmount)} сохранено.`
      );
      setTimeout(() => setSavedNotice(null), 4000);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRepeatWriteOff = (doc: WriteOff) => {
    setEditingWriteOffId(null);
    const priceMap = new Map(products.map((p) => [p.id, p]));
    const nextDraft: DraftLine[] = doc.items.map((item, idx) => {
      const latest = priceMap.get(item.productId);
      const lineName = latest ? latest.name : item.productName;
      const lineUnit = latest ? latest.unit : item.unit;
      const linePrice = latest ? latest.price : item.unitPrice;
      const knownGrams = resolveKnownPackGrams(item.productId, lineName);
      return {
        key: `${item.productId}-${Date.now()}-${idx}`,
        productId: item.productId,
        productName: lineName,
        unit: lineUnit,
        category: latest ? latest.category : item.category,
        quantity: item.quantity,
        unitPrice: linePrice,
        packGrams: knownGrams ?? undefined,
        sourcePieceUnit:
          lineUnit === 'шт' || lineUnit === 'уп' ? lineUnit : undefined,
        sourcePiecePrice:
          lineUnit === 'шт' || lineUnit === 'уп' ? linePrice : undefined,
      };
    });
    setStaffCount(doc.staffCount || 12);
    setComment(doc.comment || '');
    setDraftLines(nextDraft);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const draftQtyByProductId = useMemo(() => {
    const map = new Map<string, number>();
    for (const l of draftLines) {
      map.set(l.productId, roundQty((map.get(l.productId) ?? 0) + l.quantity));
    }
    return map;
  }, [draftLines]);

  const myRequests = useMemo(() => {
    if (!isStaff) return [];
    return requests.filter(
      (r) =>
        (currentUserId && r.authorId === currentUserId) ||
        (currentUserName && r.authorName === currentUserName)
    );
  }, [isStaff, requests, currentUserId, currentUserName]);

  return (
    <div className="space-y-4">
      {/* Header + Today quick KPI */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
            Списание на питание персонала
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            {isStaff
              ? 'Выберите продукты — заявка отправится администратору на подтверждение'
              : 'Выберите продукты из справочника — сумма и расход на человека считаются автоматически'}
          </p>
        </div>

        <div className="flex items-center gap-4 text-xs sm:text-sm text-slate-600 bg-white border border-slate-200/80 rounded-xl px-3.5 py-2 self-start sm:self-auto">
          <div>
            <span className="text-slate-400">Сегодня: </span>
            <span className="font-num font-bold text-slate-900">{formatRub(todayStats.total)}</span>
          </div>
          <span className="text-slate-300" aria-hidden="true">|</span>
          <div>
            <span className="text-slate-400">Записей: </span>
            <span className="font-num font-semibold text-slate-900">{todayStats.docsCount}</span>
          </div>
        </div>
      </div>

      {savedNotice && (
        <div className="rounded-xl bg-teal-50 border border-teal-200 px-4 py-3 text-xs sm:text-sm font-semibold text-teal-900 flex items-center gap-2">
          <Check className="w-4 h-4 text-teal-700 shrink-0" />
          <span>{savedNotice}</span>
        </div>
      )}

      {submitError && (
        <div className="rounded-xl bg-rose-50 border border-rose-200 px-4 py-3 text-xs sm:text-sm font-semibold text-rose-800">
          {submitError}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT COLUMN: Active Write-Off Builder */}
        <div className="lg:col-span-7 space-y-4">
          {/* Date & Staff Count Controls */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-4 space-y-3.5">
            {editingWriteOffId && (
              <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-amber-900">
                  Редактирование сохранённого списания ({formatDateShortRu(writeOffDate)})
                </span>
                <button
                  type="button"
                  onClick={handleCancelEdit}
                  className="text-amber-800 hover:text-amber-950 font-semibold underline underline-offset-2 cursor-pointer shrink-0"
                >
                  Отмена
                </button>
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Calendar className="w-4 h-4 text-slate-400 shrink-0" />
                <label htmlFor="writeoff-date" className="text-xs font-medium text-slate-600 shrink-0">
                  Дата:
                </label>
                <input
                  id="writeoff-date"
                  type="date"
                  value={writeOffDate}
                  onChange={(e) => setWriteOffDate(e.target.value || todayKey)}
                  className="min-h-[40px] rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs sm:text-sm font-semibold text-slate-900 focus:bg-white focus:border-teal-600 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-between sm:justify-end gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
                  <Users className="w-3.5 h-3.5 text-slate-400" />
                  <span>Сотрудников:</span>
                </span>
                <div className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-50">
                  <button
                    type="button"
                    onClick={() => setStaffCount((c) => Math.max(1, c - 1))}
                    aria-label="Уменьшить количество сотрудников"
                    className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-700 hover:bg-slate-200/60 rounded-l-xl cursor-pointer"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <input
                    type="number"
                    min="1"
                    max="999"
                    inputMode="numeric"
                    value={staffCount}
                    onChange={(e) => {
                      const v = parseInt(e.target.value, 10);
                      setStaffCount(Number.isFinite(v) && v > 0 ? v : 1);
                    }}
                    className="w-12 text-center bg-transparent font-num text-sm font-bold text-slate-900 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setStaffCount((c) => c + 1)}
                    aria-label="Увеличить количество сотрудников"
                    className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-700 hover:bg-slate-200/60 rounded-r-xl cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {/* Active Draft Lines */}
            {draftLines.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-6 text-center space-y-2.5">
                <p className="text-sm font-medium text-slate-700">Список списания пуст</p>
                <p className="text-xs text-slate-500">
                  {isStaff
                    ? 'Нажмите на продукт в подборке ниже, чтобы добавить его в заявку.'
                    : 'Нажмите на продукт в подборке ниже или добавьте произвольную строку вручную.'}
                </p>
                {!isStaff && (
                  <button
                    type="button"
                    onClick={handleAddBlankLine}
                    className="min-h-[38px] inline-flex items-center gap-1.5 px-3.5 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Добавить строку вручную</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="divide-y divide-slate-100">
                  {draftLines.map((line) => {
                    const lineSum = roundMoney(line.quantity * line.unitPrice);
                    const isPieceUnit = line.unit === 'шт' || line.unit === 'уп';
                    const step = isPieceUnit
                      ? 1
                      : line.unit === 'г' || line.unit === 'мл'
                        ? 50
                        : 0.1;

                    const quickButtons: Array<{ label: string; delta: number }> =
                      line.unit === 'кг'
                        ? [
                            { label: '+50г', delta: 0.05 },
                            { label: '+100г', delta: 0.1 },
                            { label: '+500г', delta: 0.5 },
                          ]
                        : line.unit === 'л'
                          ? [
                              { label: '+50мл', delta: 0.05 },
                              { label: '+100мл', delta: 0.1 },
                              { label: '+500мл', delta: 0.5 },
                            ]
                          : line.unit === 'г' || line.unit === 'мл'
                            ? [
                                { label: '+10', delta: 10 },
                                { label: '+50', delta: 50 },
                                { label: '+100', delta: 100 },
                              ]
                            : [
                                { label: '+1', delta: 1 },
                                { label: '+5', delta: 5 },
                              ];

                    const subWeightHint =
                      (line.unit === 'кг' || line.unit === 'л') && line.quantity > 0
                        ? `= ${Math.round(line.quantity * 1000)} ${line.unit === 'л' ? 'мл' : 'г'}`
                        : null;

                    const knownPackGrams = resolveKnownPackGrams(
                      line.productId,
                      line.productName,
                      line.packGrams
                    );
                    const priceDecimals = isSmallUnit(line.unit) ? 4 : 2;
                    const quickGramUnit: 'г' | 'мл' =
                      extractPackWeightFromName(line.productName)?.targetUnit === 'л'
                        ? 'мл'
                        : 'г';
                    const quickGramPrice =
                      isPieceUnit && knownPackGrams && knownPackGrams > 0
                        ? roundUnitPrice(line.unitPrice / knownPackGrams, quickGramUnit)
                        : null;

                    return (
                      <div key={line.key} className="py-3 first:pt-1 last:pb-1 space-y-2.5">
                        {/* Name & Remove */}
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={line.productName}
                            readOnly={isStaff}
                            onChange={(e) => {
                              if (!isStaff) {
                                updateLine(line.key, { productName: e.target.value });
                              }
                            }}
                            placeholder="Название продукта..."
                            aria-label="Название продукта"
                            className={`flex-1 min-w-0 min-h-[38px] rounded-lg border border-slate-200 px-2.5 text-sm font-semibold text-slate-900 ${
                              isStaff ? 'bg-slate-50/80 text-slate-800' : 'focus:border-teal-600 focus:outline-none'
                            }`}
                          />
                          <button
                            type="button"
                            onClick={() => removeLine(line.key)}
                            aria-label={`Убрать ${line.productName || 'строку'}`}
                            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer shrink-0"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>

                        {/* Directly Editable Qty, Unit, Price per Unit, Line Sum */}
                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                          <div className="sm:col-span-6">
                            <div className="flex items-center justify-between mb-0.5">
                              <span className="text-[10px] font-semibold text-slate-400">
                                Количество и ед. изм.
                              </span>
                              {subWeightHint && (
                                <span className="text-[10px] font-num font-semibold text-teal-700">
                                  {subWeightHint}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5">
                              <div className="flex-1 inline-flex items-center rounded-xl border border-slate-200 bg-slate-50">
                                <button
                                  type="button"
                                  onClick={() => updateLineQuantity(line.key, line.quantity - step)}
                                  aria-label="Уменьшить количество"
                                  className="min-h-[40px] min-w-[38px] flex items-center justify-center text-slate-700 hover:bg-slate-200/70 rounded-l-xl cursor-pointer"
                                >
                                  <Minus className="w-3.5 h-3.5" />
                                </button>
                                <div className="flex-1 flex justify-center px-1">
                                  <DecimalInput
                                    value={line.quantity}
                                    decimals={3}
                                    ariaLabel={`Количество (${line.unit})`}
                                    onChange={(next) => updateLineQuantity(line.key, next)}
                                    className="w-full min-w-[54px] text-center bg-transparent font-num text-sm font-bold text-slate-900 placeholder:text-slate-300 focus:outline-none"
                                  />
                                </div>
                                <button
                                  type="button"
                                  onClick={() => updateLineQuantity(line.key, line.quantity + step)}
                                  aria-label="Увеличить количество"
                                  className="min-h-[40px] min-w-[38px] flex items-center justify-center text-slate-700 hover:bg-slate-200/70 rounded-r-xl cursor-pointer"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                </button>
                              </div>

                              <select
                                value={line.unit}
                                onChange={(e) =>
                                  handleChangeLineUnit(line, e.target.value as UnitType)
                                }
                                aria-label="Единица измерения"
                                className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-2 text-xs sm:text-sm font-semibold text-slate-800"
                              >
                                {UNITS.map((u) => {
                                  const isWeightChoice = u === 'г' || u === 'кг' || u === 'мл' || u === 'л';
                                  const isPieceChoice = u === 'шт' || u === 'уп';
                                  const staffDisabled =
                                    isStaff &&
                                    u !== line.unit &&
                                    ((isPieceUnit && isWeightChoice && !(knownPackGrams && knownPackGrams > 0)) ||
                                      (!isPieceUnit &&
                                        isPieceChoice &&
                                        !(knownPackGrams && knownPackGrams > 0) &&
                                        line.sourcePieceUnit !== u) ||
                                      (isPieceUnit && isPieceChoice) ||
                                      (!isPieceUnit &&
                                        isWeightChoice &&
                                        !((line.unit === 'кг' && u === 'г') ||
                                          (line.unit === 'г' && u === 'кг') ||
                                          (line.unit === 'л' && u === 'мл') ||
                                          (line.unit === 'мл' && u === 'л') ||
                                          (knownPackGrams && knownPackGrams > 0))));
                                  return (
                                    <option key={u} value={u} disabled={Boolean(staffDisabled)}>
                                      {u}
                                    </option>
                                  );
                                })}
                              </select>
                            </div>
                          </div>

                          <div className="sm:col-span-3">
                            <label className="block text-[10px] font-semibold text-slate-400 mb-0.5">
                              Цена за 1 {line.unit}
                            </label>
                            {isStaff ? (
                              <div
                                title="Цена задаётся администратором в справочнике"
                                className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-slate-50/90 px-2.5 flex items-center font-num text-sm font-semibold text-slate-600 select-none"
                              >
                                {formatUnitPriceRub(line.unitPrice, line.unit)}
                              </div>
                            ) : (
                              <div className="flex items-center gap-1">
                                <DecimalInput
                                  value={line.unitPrice}
                                  decimals={priceDecimals}
                                  placeholder="0"
                                  ariaLabel={`Цена за 1 ${line.unit}`}
                                  onChange={(nextPrice) =>
                                    updateLine(line.key, {
                                      unitPrice: nextPrice,
                                      ...(line.unit === 'шт' || line.unit === 'уп'
                                        ? { sourcePieceUnit: line.unit, sourcePiecePrice: nextPrice }
                                        : { sourcePieceUnit: undefined, sourcePiecePrice: undefined }),
                                    })
                                  }
                                  className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-white px-2.5 font-num text-sm font-semibold text-slate-900 focus:border-teal-600 focus:outline-none"
                                />
                                <span className="text-xs text-slate-500 shrink-0">₽</span>
                              </div>
                            )}
                          </div>

                          <div className="sm:col-span-3">
                            <label className="block text-[10px] font-semibold text-slate-400 mb-0.5">
                              Сумма
                            </label>
                            {isStaff ? (
                              <div
                                title="Сумма рассчитывается автоматически по цене справочника"
                                className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-slate-50/90 px-2.5 flex items-center font-num text-sm font-bold text-slate-900 select-none"
                              >
                                {formatRub(lineSum)}
                              </div>
                            ) : (
                              <div className="flex items-center gap-1">
                                <DecimalInput
                                  value={lineSum}
                                  decimals={2}
                                  placeholder="0"
                                  ariaLabel="Сумма"
                                  onChange={(nextSum) => {
                                    const qty = line.quantity > 0 ? line.quantity : 1;
                                    const nextPrice = roundUnitPrice(nextSum / qty, line.unit);
                                    updateLine(line.key, {
                                      quantity: line.quantity > 0 ? line.quantity : 1,
                                      unitPrice: nextPrice,
                                      ...(line.unit === 'шт' || line.unit === 'уп'
                                        ? { sourcePieceUnit: line.unit, sourcePiecePrice: nextPrice }
                                        : { sourcePieceUnit: undefined, sourcePiecePrice: undefined }),
                                    });
                                  }}
                                  className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-slate-50/70 px-2.5 font-num text-sm font-bold text-slate-900 focus:bg-white focus:border-teal-600 focus:outline-none"
                                />
                                <span className="text-xs text-slate-500 shrink-0">₽</span>
                              </div>
                            )}
                          </div>
                        </div>

                        {line.sourcePieceUnit && line.packGrams && !isPieceUnit && (
                          <div className="text-[11px] text-teal-800 flex flex-wrap items-center gap-x-2">
                            <span>
                              Расчёт из 1 {line.sourcePieceUnit} = {line.packGrams}{' '}
                              {line.unit === 'л' || line.unit === 'мл' ? 'мл' : 'г'}
                              {line.sourcePiecePrice !== undefined
                                ? ` (${formatRub(line.sourcePiecePrice)})`
                                : ''}
                            </span>
                            {!isStaff && (
                              <button
                                type="button"
                                onClick={() =>
                                  updateLine(line.key, {
                                    calcOpen: !line.calcOpen,
                                    calcWeight: String(line.packGrams ?? ''),
                                    calcWeightUnit: line.unit === 'л' || line.unit === 'мл' ? 'мл' : 'г',
                                  })
                                }
                                className="font-semibold underline underline-offset-2 hover:text-teal-950 cursor-pointer"
                              >
                                изм. вес
                              </button>
                            )}
                          </div>
                        )}

                        {/* Quick increment buttons & optional weight helper */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {quickButtons.map((btn) => (
                              <button
                                key={btn.label}
                                type="button"
                                onClick={() => updateLineQuantity(line.key, line.quantity + btn.delta)}
                                className="min-h-[34px] px-2.5 rounded-lg bg-slate-100 text-xs font-num font-semibold text-slate-700 hover:bg-slate-200 cursor-pointer whitespace-nowrap"
                              >
                                {btn.label}
                              </button>
                            ))}
                          </div>

                          <div className="flex items-center gap-1.5 flex-wrap">
                            {quickGramPrice !== null && (
                              <button
                                type="button"
                                onClick={() => handleChangeLineUnit(line, quickGramUnit)}
                                className="min-h-[34px] inline-flex items-center gap-1 px-2.5 rounded-lg border border-teal-200 bg-teal-50/80 text-xs font-semibold text-teal-800 hover:bg-teal-100 cursor-pointer"
                              >
                                <Scale className="w-3.5 h-3.5 shrink-0" />
                                <span>
                                  В {quickGramUnit} ({formatUnitPriceRub(quickGramPrice, quickGramUnit)}/{quickGramUnit})
                                </span>
                              </button>
                            )}

                            {!isStaff && (
                              <button
                                type="button"
                                onClick={() =>
                                  updateLine(line.key, {
                                    calcOpen: !line.calcOpen,
                                    calcWeight: line.calcWeight ?? (knownPackGrams ? String(knownPackGrams) : ''),
                                    calcWeightUnit:
                                      line.calcWeightUnit ??
                                      (line.unit === 'л' || line.unit === 'мл' ? 'мл' : 'г'),
                                  })
                                }
                                className="min-h-[34px] inline-flex items-center gap-1 px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 cursor-pointer"
                              >
                                <Scale className="w-3.5 h-3.5 shrink-0" />
                                <span>Вес 1 {line.sourcePieceUnit ?? line.unit}</span>
                              </button>
                            )}
                          </div>
                        </div>

                        {!isStaff && line.calcOpen && (() => {
                          const rawW = parseFloat((line.calcWeight ?? '').replace(',', '.'));
                          const wUnit = line.calcWeightUnit ?? 'г';
                          const gramsPreview =
                            Number.isFinite(rawW) && rawW > 0
                              ? wUnit === 'кг' || wUnit === 'л'
                                ? Math.round(rawW * 1000)
                                : Math.round(rawW)
                              : 0;
                          const piecePricePreview =
                            line.sourcePiecePrice !== undefined &&
                            (line.unit === 'г' || line.unit === 'мл' || line.unit === 'кг' || line.unit === 'л')
                              ? line.sourcePiecePrice
                              : line.unitPrice;
                          const unitPricePreview =
                            gramsPreview > 0
                              ? wUnit === 'г' || wUnit === 'мл'
                                ? roundUnitPrice(piecePricePreview / gramsPreview, wUnit)
                                : roundUnitPrice((piecePricePreview * 1000) / gramsPreview, wUnit)
                              : null;

                          return (
                            <div className="rounded-xl bg-teal-50/50 border border-teal-200/80 px-3 py-2 flex flex-wrap items-center gap-2 text-xs">
                              <span className="text-slate-700 font-medium">
                                Сколько в 1 {line.sourcePieceUnit ?? line.unit}:
                              </span>
                              <input
                                type="text"
                                inputMode="decimal"
                                placeholder="Напр. 400"
                                value={line.calcWeight ?? ''}
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  if (raw === '' || /^\d*[.,]?\d{0,3}$/.test(raw)) {
                                    updateLine(line.key, { calcWeight: raw });
                                  }
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    handleApplyWeightCalc(line);
                                  }
                                }}
                                className="w-24 min-h-[34px] rounded-lg border border-slate-300 bg-white px-2.5 font-num text-xs font-semibold text-slate-900"
                              />
                              <select
                                value={wUnit}
                                onChange={(e) =>
                                  updateLine(line.key, {
                                    calcWeightUnit: e.target.value as 'г' | 'мл' | 'кг' | 'л',
                                  })
                                }
                                className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-2 text-xs text-slate-800"
                              >
                                <option value="г">г</option>
                                <option value="кг">кг</option>
                                <option value="мл">мл</option>
                                <option value="л">л</option>
                              </select>
                              {unitPricePreview !== null && (
                                <span className="font-num font-semibold text-teal-800">
                                  = {formatUnitPriceRub(unitPricePreview, wUnit)}/{wUnit}
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => handleApplyWeightCalc(line)}
                                className="min-h-[34px] px-3 rounded-lg bg-teal-700 text-xs font-semibold text-white hover:bg-teal-800 cursor-pointer"
                              >
                                Рассчитать цену
                              </button>
                              <button
                                type="button"
                                onClick={() => updateLine(line.key, { calcOpen: false })}
                                className="min-h-[34px] px-2.5 rounded-lg text-xs text-slate-600 hover:bg-slate-200/60 cursor-pointer"
                              >
                                Отмена
                              </button>
                            </div>
                          );
                        })()}
                      </div>
                    );
                  })}
                </div>

                {!isStaff && (
                  <button
                    type="button"
                    onClick={handleAddBlankLine}
                    className="w-full min-h-[38px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-300 bg-slate-50/50 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Добавить строку</span>
                  </button>
                )}
              </div>
            )}

            {/* Total Summary & Commit Button */}
            {draftLines.length > 0 && (
              <div className="pt-3 border-t border-slate-200/80 space-y-3">
                <input
                  type="text"
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="Что готовили (например: борщ, гречка с курицей, салат)..."
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-teal-600 focus:outline-none"
                />

                <div className="flex items-center justify-between gap-3 bg-slate-50 rounded-xl px-4 py-3">
                  <div>
                    <div className="text-xs text-slate-500">
                      Итого ({draftTotals.count} поз.) · На 1 чел.:{' '}
                      <span className="font-num font-semibold text-slate-800">
                        {formatRub(draftTotals.perPerson)}
                      </span>
                    </div>
                    <div className="font-num text-xl sm:text-2xl font-extrabold text-slate-900 mt-0.5">
                      {formatRub(draftTotals.totalAmount)}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleCommitWriteOff}
                    disabled={draftTotals.count === 0 || isSubmitting}
                    className="min-h-[48px] px-5 rounded-xl bg-teal-700 text-sm font-semibold text-white hover:bg-teal-800 active:scale-[0.99] disabled:opacity-45 transition-all whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {isSubmitting
                      ? 'Сохранение...'
                      : editingWriteOffId
                        ? 'Сохранить изменения'
                        : isStaff
                          ? 'Отправить заявку'
                          : 'Провести списание'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Quick Product Picker from Catalog */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-900">Добавить из справочника</h2>
              {!isStaff && (
                <button
                  type="button"
                  onClick={() => setShowCustomForm((v) => !v)}
                  className="min-h-[38px] px-3 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                >
                  {showCustomForm ? 'Скрыть форму' : '+ Свой продукт'}
                </button>
              )}
            </div>

            {!isStaff && showCustomForm && (
              <form
                onSubmit={handleAddCustomItem}
                className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-2.5"
              >
                <div className="text-xs font-semibold text-slate-700">Быстрая позиция</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                    placeholder="Название продукта"
                    className="min-h-[42px] rounded-lg border border-slate-200 bg-white px-3 text-sm"
                    required
                  />
                  <select
                    value={customCategory}
                    onChange={(e) => setCustomCategory(e.target.value as CategoryType)}
                    className="min-h-[42px] rounded-lg border border-slate-200 bg-white px-3 text-sm"
                  >
                    {CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="text"
                    inputMode="decimal"
                    value={customQty}
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (raw === '' || /^\d*[.,]?\d{0,3}$/.test(raw)) {
                        setCustomQty(raw);
                      }
                    }}
                    placeholder="0.250"
                    className="min-h-[42px] rounded-lg border border-slate-200 bg-white px-3 font-num text-sm"
                    required
                  />
                  <select
                    value={customUnit}
                    onChange={(e) => setCustomUnit(e.target.value as UnitType)}
                    className="min-h-[42px] rounded-lg border border-slate-200 bg-white px-2 text-sm"
                  >
                    {UNITS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={customPrice}
                    onChange={(e) => {
                      const raw = e.target.value;
                      const maxDec = customUnit === 'г' || customUnit === 'мл' ? 4 : 2;
                      const pat = new RegExp(`^\\d*[.,]?\\d{0,${maxDec}}$`);
                      if (raw === '' || pat.test(raw)) {
                        setCustomPrice(raw);
                      }
                    }}
                    placeholder="Цена ₽"
                    className="min-h-[42px] rounded-lg border border-slate-200 bg-white px-3 font-num text-sm"
                    required
                  />
                </div>
                <div className="flex items-center justify-between gap-2 pt-1">
                  {!isStaff ? (
                    <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={saveToCatalog}
                        onChange={(e) => setSaveToCatalog(e.target.checked)}
                        className="w-4 h-4 accent-teal-700 rounded"
                      />
                      <span>Сохранить в справочник цен</span>
                    </label>
                  ) : (
                    <span className="text-[11px] text-slate-500">Разовая позиция для заявки</span>
                  )}
                  <button
                    type="submit"
                    className="min-h-[40px] px-4 rounded-lg bg-slate-900 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
                  >
                    Добавить
                  </button>
                </div>
              </form>
            )}

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Быстрый поиск продукта..."
                className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/70 pl-10 pr-4 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-teal-600 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              {(['Все', ...CATEGORIES] as const).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    categoryFilter === cat
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[360px] overflow-y-auto pr-0.5">
              {filteredCatalog.map((product) => {
                const inDraftQty = draftQtyByProductId.get(product.id) ?? 0;
                return (
                  <button
                    key={product.id}
                    type="button"
                    onClick={() => handleAddFromCatalog(product)}
                    className={`min-h-[54px] text-left rounded-xl border px-3.5 py-2.5 flex items-center justify-between gap-2 transition-all active:scale-[0.99] cursor-pointer ${
                      inDraftQty > 0
                        ? 'border-teal-600 bg-teal-50/50'
                        : 'border-slate-200/80 bg-white hover:border-slate-300 hover:bg-slate-50/70'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 truncate">
                        {product.name}
                      </div>
                      <div className="text-xs text-slate-500 font-num">
                        {formatUnitPriceRub(product.price, product.unit)} / {product.unit}
                        {inDraftQty > 0 && (
                          <span className="text-teal-700 font-semibold">
                            {' '}· в списке: {formatQty(inDraftQty)}
                          </span>
                        )}
                      </div>
                    </div>
                    <span className="w-8 h-8 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                      <Plus className="w-4 h-4" />
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: History by Date ("Что кушали и сколько стоило") */}
        <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200/80 p-4 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900">История по датам</h2>
              <p className="text-xs text-slate-500">Выберите дату — что готовили и сколько вышло</p>
            </div>
            <input
              type="date"
              aria-label="Выбрать дату в истории"
              value={historyDate}
              onChange={(e) => setHistoryDate(e.target.value || todayKey)}
              className="min-h-[40px] rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs font-semibold text-slate-900 focus:bg-white focus:border-teal-600 focus:outline-none shrink-0"
            />
          </div>

          {/* Horizontal Quick-Date Scroller */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {quickDates.map((d) => {
              const active = historyDate === d.dateKey;
              const isToday = d.dateKey === todayKey;
              return (
                <button
                  key={d.dateKey}
                  type="button"
                  onClick={() => setHistoryDate(d.dateKey)}
                  className={`min-h-[48px] px-3 py-1.5 rounded-xl text-left transition-colors whitespace-nowrap shrink-0 cursor-pointer border ${
                    active
                      ? 'bg-slate-900 text-white border-slate-900'
                      : d.hasRecords
                        ? 'bg-teal-50/60 text-slate-900 border-teal-200/80 hover:bg-teal-50'
                        : 'bg-slate-50 text-slate-600 border-slate-200/80 hover:bg-slate-100'
                  }`}
                >
                  <div className="text-[11px] font-semibold">
                    {isToday ? 'Сегодня' : formatDateShortRu(d.dateKey)}
                  </div>
                  <div
                    className={`font-num text-[11px] ${
                      active ? 'text-slate-200' : d.hasRecords ? 'text-teal-800 font-semibold' : 'text-slate-400'
                    }`}
                  >
                    {d.hasRecords ? formatRub(d.total) : 'нет записей'}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Selected Date Summary */}
          <div className="rounded-xl bg-slate-50 border border-slate-200/70 px-3.5 py-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-900 truncate">
                {formatDateLongRu(historyDate)}
              </div>
              <div className="text-xs text-slate-500 mt-0.5">
                {selectedDaySummary.count > 0
                  ? `Списаний: ${selectedDaySummary.count} · Сотрудников: ${selectedDaySummary.totalStaff} · ${formatRub(selectedDaySummary.perPerson)} / чел.`
                  : 'За этот день списаний нет'}
              </div>
            </div>
            <div className="font-num text-base sm:text-lg font-extrabold text-slate-900 shrink-0">
              {formatRub(selectedDaySummary.totalCost)}
            </div>
          </div>

          {/* Selected Date Meals & Products List */}
          {selectedDayDocs.length === 0 ? (
            <div className="py-6 text-center space-y-3">
              <p className="text-xs text-slate-500">
                На выбранную дату ({formatDateShortRu(historyDate)}) нет сохранённых продуктов.
              </p>
              {writeOffDate !== historyDate && (
                <button
                  type="button"
                  onClick={() => {
                    setWriteOffDate(historyDate);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
                >
                  Записать списание на {formatDateShortRu(historyDate)}
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {selectedDayDocs.map((doc) => {
                const isConfirmDelete = confirmDeleteId === doc.id;
                const perPerson =
                  doc.staffCount > 0 ? roundMoney(doc.totalAmount / doc.staffCount) : 0;

                return (
                  <div key={doc.id} className="py-3.5 first:pt-1 last:pb-1 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-slate-900">
                          {doc.comment ? doc.comment : 'Питание персонала'}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5">
                          {formatTimeRu(doc.createdAt)} · {doc.staffCount} чел. ·{' '}
                          <span className="font-num">{formatRub(perPerson)}/чел.</span>
                        </div>
                      </div>
                      <span className="font-num text-sm sm:text-base font-extrabold text-teal-800 shrink-0">
                        {formatRub(doc.totalAmount)}
                      </span>
                    </div>

                    <ul className="space-y-1.5 text-xs bg-slate-50/70 rounded-xl p-2.5 border border-slate-100">
                      {doc.items.map((item, idx) => (
                        <li
                          key={idx}
                          className="flex items-center justify-between gap-2 text-slate-700"
                        >
                          <span className="truncate">
                            {item.productName}{' '}
                            <span className="text-slate-400 font-num">
                              · {formatQty(item.quantity)} {item.unit}
                              {(item.unit === 'кг' || item.unit === 'л') && item.quantity > 0 && item.quantity < 1
                                ? ` (${Math.round(item.quantity * 1000)} ${item.unit === 'кг' ? 'г' : 'мл'})`
                                : ''}
                              {' × '}
                              {formatUnitPriceRub(item.unitPrice, item.unit)}
                            </span>
                          </span>
                          <span className="font-num font-semibold text-slate-900 shrink-0">
                            {formatRub(item.total)}
                          </span>
                        </li>
                      ))}
                    </ul>

                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                          type="button"
                          onClick={() => handleRepeatWriteOff(doc)}
                          className="min-h-[38px] inline-flex items-center gap-1.5 px-3 rounded-lg bg-slate-100 text-xs font-semibold text-slate-800 hover:bg-slate-200 cursor-pointer"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          <span>Повторить</span>
                        </button>

                        {!isStaff && onUpdateWriteOff && (
                          <button
                            type="button"
                            onClick={() => handleStartEditWriteOff(doc)}
                            className="min-h-[38px] inline-flex items-center gap-1.5 px-3 rounded-lg bg-teal-50 border border-teal-200 text-xs font-semibold text-teal-800 hover:bg-teal-100 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>Редактировать</span>
                          </button>
                        )}
                      </div>

                      {!isStaff && (
                        isConfirmDelete ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                onDeleteWriteOff(doc.id);
                                if (editingWriteOffId === doc.id) {
                                  handleCancelEdit();
                                }
                                setConfirmDeleteId(null);
                              }}
                              className="min-h-[38px] px-3 rounded-lg bg-rose-600 text-xs font-semibold text-white hover:bg-rose-700 cursor-pointer"
                            >
                              Удалить
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="min-h-[38px] px-2.5 rounded-lg bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer"
                            >
                              Отмена
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(doc.id)}
                            className="min-h-[38px] inline-flex items-center gap-1 px-2.5 rounded-lg text-xs font-semibold text-rose-700 hover:bg-rose-50 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Удалить</span>
                          </button>
                        )
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Staff's Own Submitted Requests */}
          {isStaff && myRequests.length > 0 && (
            <div className="pt-4 border-t border-slate-200 space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider">
                  Мои заявки на подтверждение
                </h3>
                <span className="text-xs font-num text-slate-500">{myRequests.length}</span>
              </div>
              <div className="space-y-2 max-h-64 overflow-y-auto pr-0.5">
                {myRequests.slice(0, 10).map((req) => (
                  <div
                    key={req.id}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 truncate">
                        {req.comment || `${req.items.length} поз.`} · {formatDateShortRu(req.dateKey)}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 font-num">
                        {formatRub(req.totalAmount)} · {req.staffCount} чел.
                      </div>
                    </div>
                    <span
                      className={`px-2 py-1 rounded-lg text-[11px] font-bold shrink-0 ${
                        req.status === 'pending'
                          ? 'bg-amber-100 text-amber-800 border border-amber-200'
                          : req.status === 'approved'
                            ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                            : 'bg-rose-100 text-rose-800 border border-rose-200'
                      }`}
                    >
                      {req.status === 'pending'
                        ? 'Ожидает'
                        : req.status === 'approved'
                          ? 'Подтверждено'
                          : 'Отклонено'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
