import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  Camera,
  Check,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileUp,
  Loader2,
  Plus,
  RotateCw,
  Scale,
  ScanLine,
  Trash2,
  Upload,
} from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import {
  arrayBufferToBase64,
  generateSampleExcelInvoice,
  isExcelFile,
  isPdfFile,
  parseExcelInvoiceFile,
} from '../lib/invoiceFileParser';
import { CATEGORIES, UNITS } from '../lib/storage';
import { getAuthHeaders, parseJsonResponse, requestInvoiceMatch } from '../lib/teamSync';
import {
  compressImageToBase64,
  extractPackWeightFromName,
  formatDateTimeRu,
  formatUnitPriceRub,
  generateSampleInvoiceFile,
  guessCategoryByName,
  matchProductByName,
  roundMoney,
  roundQty,
  roundUnitPrice,
} from '../lib/utils';
import type {
  CategoryType,
  OcrInvoiceLog,
  OcrResponsePayload,
  Product,
  UnitType,
} from '../types';
import type { DraftLine } from './WriteOffView';

interface OcrReviewRow {
  rowId: string;
  selected: boolean;
  name: string;
  quantity: number;
  unit: UnitType;
  unitPrice: number;
  lineTotal: number;
  initialUnitPrice: number;
  initialLineTotal: number;
  matchedProductId: string; // '' means create new product
  newCategory: CategoryType;
  packGrams?: number;
  sourcePieceUnit?: 'шт' | 'уп';
  sourcePiecePrice?: number;
  sourcePieceQty?: number;
  calcOpen?: boolean;
  calcWeight?: string;
  calcWeightUnit?: 'г' | 'мл' | 'кг' | 'л';
}

function parseDecimalStr(raw: string, decimals: number): number {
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
  decimals?: number;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
}

const DecimalInput: React.FC<DecimalInputProps> = ({
  value,
  onChange,
  decimals = 2,
  placeholder = '0',
  ariaLabel,
  className = '',
}) => {
  const [text, setText] = useState<string>(() => (value === 0 ? '' : String(value)));
  const [focused, setFocused] = useState(false);
  const textRef = useRef(text);
  textRef.current = text;

  React.useEffect(() => {
    if (!focused && parseDecimalStr(textRef.current, decimals) !== value) {
      setText(value === 0 ? '' : String(value));
    }
  }, [value, decimals, focused]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    const regex = new RegExp(`^\\d*[.,]?\\d{0,${decimals}}$`);
    if (raw === '' || regex.test(raw)) {
      setText(raw);
      onChange(parseDecimalStr(raw, decimals));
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
      placeholder={placeholder}
      value={text}
      onFocus={() => setFocused(true)}
      onChange={handleChange}
      onBlur={handleBlur}
      className={className}
    />
  );
};

interface OcrInvoiceViewProps {
  products: Product[];
  ocrLogs: OcrInvoiceLog[];
  onApplyPriceUpdates: (payload: {
    supplierName: string;
    invoiceNumber: string;
    invoiceDate: string;
    rows: OcrReviewRow[];
  }) => { updatedCount: number; addedCount: number; appliedProducts: Array<{ product: Product; quantity: number }> };
  onTransferToWriteOff: (lines: DraftLine[]) => void;
}

export const OcrInvoiceView: React.FC<OcrInvoiceViewProps> = ({
  products,
  ocrLogs,
  onApplyPriceUpdates,
  onTransferToWriteOff,
}) => {
  const isOnline = useOnlineStatus();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);

  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [selectedFileType, setSelectedFileType] = useState<'excel' | 'pdf' | 'image' | null>(null);
  const [selectedFileSize, setSelectedFileSize] = useState<string | null>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [lastFailedFile, setLastFailedFile] = useState<File | null>(null);

  const [supplierName, setSupplierName] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState('');
  const [ocrNote, setOcrNote] = useState('');
  const [treatFilePriceAsTotal, setTreatFilePriceAsTotal] = useState(false);
  const [reviewRows, setReviewRows] = useState<OcrReviewRow[]>([]);

  const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} Б`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
  };

  const processFile = async (file: File) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setIsProcessing(true);
    setLastFailedFile(file);

    setSelectedFileName(file.name);
    setSelectedFileSize(formatFileSize(file.size));

    try {
      let data: OcrResponsePayload;

      if (isExcelFile(file)) {
        setSelectedFileType('excel');
        setPreviewUrl(null);
        // Instant client-side Excel parsing without network/API limits
        data = await parseExcelInvoiceFile(file);
      } else if (isPdfFile(file)) {
        setSelectedFileType('pdf');
        setPreviewUrl(null);

        if (!isOnline) {
          throw new Error('Для распознавания PDF-накладной требуется подключение к интернету.');
        }

        const buffer = await file.arrayBuffer();
        const base64 = arrayBufferToBase64(buffer);

        const response = await fetch('/api/ocr-invoice', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
          body: JSON.stringify({ imageBase64: base64, mimeType: 'application/pdf' }),
        });

        const respData = await parseJsonResponse<OcrResponsePayload & { error?: string }>(
          response,
          'Не удалось распознать PDF-накладную.'
        );
        if (!response.ok) {
          throw new Error(respData.error || 'Не удалось распознать PDF-накладную.');
        }
        data = respData;
      } else {
        setSelectedFileType('image');
        if (!isOnline) {
          throw new Error('Для OCR-распознавания фото накладной требуется подключение к интернету.');
        }

        const { base64, mimeType, previewUrl: url } = await compressImageToBase64(file);
        setPreviewUrl(url);

        const response = await fetch('/api/ocr-invoice', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
          body: JSON.stringify({ imageBase64: base64, mimeType }),
        });

        const respData = await parseJsonResponse<OcrResponsePayload & { error?: string }>(
          response,
          'Не удалось распознать фото накладной.'
        );
        if (!response.ok) {
          throw new Error(respData.error || 'Не удалось распознать фото накладной.');
        }
        data = respData;
      }

      setSupplierName(data.supplierName || '');
      setInvoiceNumber(data.invoiceNumber || '');
      setInvoiceDate(data.invoiceDate || '');
      setOcrNote(data.note || '');
      setTreatFilePriceAsTotal(false);

      let mapped: OcrReviewRow[] = (data.items || []).map((item, idx) => {
        const matched = matchProductByName(item.name, products);
        const qty = item.quantity && item.quantity > 0 ? roundQty(item.quantity) : 1;
        const unit: UnitType = (item.unit as UnitType) || 'кг';
        const lineTotal = roundMoney(
          item.lineTotal && item.lineTotal > 0 ? item.lineTotal : qty * (item.unitPrice || 0)
        );
        const unitPrice =
          item.unitPrice && item.unitPrice > 0
            ? roundUnitPrice(item.unitPrice, unit)
            : qty > 0 && lineTotal > 0
              ? roundUnitPrice(lineTotal / qty, unit)
              : 0;
        const parsedPack = extractPackWeightFromName(item.name);
        const isPiece = unit === 'шт' || unit === 'уп';
        const defaultCalcUnit: 'г' | 'мл' | 'кг' | 'л' =
          parsedPack?.targetUnit === 'л' || unit === 'л' || unit === 'мл' ? 'мл' : 'г';

        return {
          rowId: `ocr-${Date.now()}-${idx}`,
          selected: true,
          name: item.name,
          quantity: qty,
          unit,
          unitPrice,
          lineTotal,
          initialUnitPrice: unitPrice,
          initialLineTotal: lineTotal,
          matchedProductId: matched ? matched.id : '',
          newCategory: matched ? matched.category : guessCategoryByName(item.name),
          packGrams: parsedPack?.gramsOrMl,
          sourcePieceUnit: isPiece ? unit : undefined,
          sourcePiecePrice: isPiece ? unitPrice : undefined,
          sourcePieceQty: isPiece ? qty : undefined,
          calcOpen: false,
          calcWeight: parsedPack ? String(parsedPack.gramsOrMl) : '',
          calcWeightUnit: defaultCalcUnit,
        };
      });

      // Semantic matching + category assignment via Gemini for unmatched/ambiguous items (e.g. "Курица филе" vs "Куриная грудка")
      if (isOnline && mapped.length > 0 && products.length > 0) {
        const aiMatches = await requestInvoiceMatch(
          mapped.map((r) => ({ rowId: r.rowId, name: r.name, unit: r.unit })),
          products
        );
        if (aiMatches.length > 0) {
          const byRowId = new Map(aiMatches.map((m) => [m.rowId, m]));
          const prodById = new Map(products.map((p) => [p.id, p]));
          mapped = mapped.map((row) => {
            const aiMatch = byRowId.get(row.rowId);
            if (!aiMatch) return row;
            if (!row.matchedProductId && aiMatch.matchedProductId && prodById.has(aiMatch.matchedProductId)) {
              const prod = prodById.get(aiMatch.matchedProductId)!;
              return {
                ...row,
                matchedProductId: prod.id,
                newCategory: prod.category,
              };
            }
            if (!row.matchedProductId && aiMatch.category) {
              return {
                ...row,
                newCategory: aiMatch.category,
              };
            }
            return row;
          });
        }
      }

      setReviewRows(mapped);
      if (mapped.length === 0 && !data.note) {
        setErrorMsg('Позиции в документе не найдены. Проверьте формат файла накладной.');
      } else {
        setLastFailedFile(null);
      }
    } catch (err: unknown) {
      let raw = err instanceof Error ? err.message : 'Ошибка обработки файла.';
      if (
        raw.includes('503') ||
        raw.includes('UNAVAILABLE') ||
        raw.includes('high demand') ||
        raw.includes('overloaded')
      ) {
        raw =
          'Сервер распознавания временно испытывает пиковую нагрузку. Нажмите «Повторить попытку» через пару секунд или загрузите файл в формате Excel (обрабатывается мгновенно).';
      } else if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED')) {
        raw =
          'Превышен лимит запросов к Gemini API. Подождите 30 секунд или загрузите накладную в формате Excel (обрабатывается мгновенно).';
      }
      setErrorMsg(raw);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await processFile(file);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await processFile(file);
    }
  };

  const handleRunSampleInvoice = async () => {
    try {
      const file = await generateSampleInvoiceFile();
      await processFile(file);
    } catch {
      setErrorMsg('Не удалось подготовить образец накладной.');
    }
  };

  const handleRunSampleExcel = async () => {
    try {
      const file = generateSampleExcelInvoice();
      await processFile(file);
    } catch {
      setErrorMsg('Не удалось подготовить образец Excel-накладной.');
    }
  };

  const updateRow = (rowId: string, patch: Partial<OcrReviewRow>) => {
    setReviewRows((prev) => prev.map((r) => (r.rowId === rowId ? { ...r, ...patch } : r)));
  };

  const deleteRow = (rowId: string) => {
    setReviewRows((prev) => prev.filter((r) => r.rowId !== rowId));
  };

  const handleAddBlankRow = () => {
    setReviewRows((prev) => [
      ...prev,
      {
        rowId: `ocr-${Date.now()}-${prev.length}`,
        selected: true,
        name: '',
        quantity: 1,
        unit: 'кг',
        unitPrice: 0,
        lineTotal: 0,
        initialUnitPrice: 0,
        initialLineTotal: 0,
        matchedProductId: '',
        newCategory: 'Прочее',
        calcOpen: false,
        calcWeight: '',
        calcWeightUnit: 'г',
      },
    ]);
  };

  const handleStartManualInvoice = () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setPreviewUrl(null);
    setSelectedFileName(null);
    setSelectedFileType(null);
    setSelectedFileSize(null);
    setOcrNote('');
    if (reviewRows.length === 0) {
      handleAddBlankRow();
    }
  };

  const handleChangeRowUnit = (row: OcrReviewRow, nextUnit: UnitType) => {
    if (nextUnit === row.unit) return;

    const isPieceUnit = (u: UnitType): u is 'шт' | 'уп' => u === 'шт' || u === 'уп';
    const isSmallWeight = (u: UnitType) => u === 'г' || u === 'мл';
    const isLargeWeight = (u: UnitType) => u === 'кг' || u === 'л';
    const isWeightOrVol = (u: UnitType): u is 'г' | 'мл' | 'кг' | 'л' =>
      isSmallWeight(u) || isLargeWeight(u);

    const curQty = row.quantity > 0 ? row.quantity : 1;
    const totalSum =
      row.lineTotal > 0 ? row.lineTotal : roundMoney(row.unitPrice * curQty);

    if (isWeightOrVol(row.unit) && isWeightOrVol(nextUnit)) {
      if (isLargeWeight(row.unit) && isSmallWeight(nextUnit)) {
        const nextQty = roundQty(curQty * 1000);
        const nextUnitPrice =
          totalSum > 0 && nextQty > 0
            ? roundUnitPrice(totalSum / nextQty, nextUnit)
            : roundUnitPrice(row.unitPrice / 1000, nextUnit);
        updateRow(row.rowId, {
          unit: nextUnit,
          quantity: nextQty,
          unitPrice: nextUnitPrice,
          lineTotal: totalSum > 0 ? totalSum : roundMoney(nextUnitPrice * nextQty),
          calcWeightUnit: nextUnit,
        });
        return;
      }

      if (isSmallWeight(row.unit) && isLargeWeight(nextUnit)) {
        const nextQty = roundQty(curQty / 1000);
        const nextUnitPrice =
          totalSum > 0 && nextQty > 0
            ? roundUnitPrice(totalSum / nextQty, nextUnit)
            : roundUnitPrice(row.unitPrice * 1000, nextUnit);
        updateRow(row.rowId, {
          unit: nextUnit,
          quantity: nextQty,
          unitPrice: nextUnitPrice,
          lineTotal: totalSum > 0 ? totalSum : roundMoney(nextUnitPrice * nextQty),
          calcWeightUnit: nextUnit,
        });
        return;
      }

      updateRow(row.rowId, {
        unit: nextUnit,
        unitPrice: roundUnitPrice(row.unitPrice, nextUnit),
        calcWeightUnit: nextUnit,
      });
      return;
    }

    if (isPieceUnit(row.unit) && isWeightOrVol(nextUnit)) {
      const pieceUnit = row.unit;
      const pieceQty = curQty;
      const piecePrice = row.unitPrice;
      const grams = row.packGrams ?? extractPackWeightFromName(row.name)?.gramsOrMl;

      if (grams && grams > 0) {
        const factor = isSmallWeight(nextUnit) ? grams : grams / 1000;
        const nextQty = roundQty(pieceQty * factor);
        const nextUnitPrice =
          totalSum > 0 && nextQty > 0 ? roundUnitPrice(totalSum / nextQty, nextUnit) : 0;
        updateRow(row.rowId, {
          unit: nextUnit,
          quantity: nextQty,
          unitPrice: nextUnitPrice,
          lineTotal: totalSum,
          packGrams: grams,
          sourcePieceUnit: pieceUnit,
          sourcePiecePrice: piecePrice,
          sourcePieceQty: pieceQty,
          calcWeight: isLargeWeight(nextUnit) ? String(roundQty(grams / 1000)) : String(grams),
          calcWeightUnit: nextUnit,
        });
      } else {
        updateRow(row.rowId, {
          unit: nextUnit,
          sourcePieceUnit: pieceUnit,
          sourcePiecePrice: piecePrice,
          sourcePieceQty: pieceQty,
          calcOpen: true,
          calcWeightUnit: nextUnit,
        });
      }
      return;
    }

    if (isWeightOrVol(row.unit) && isPieceUnit(nextUnit)) {
      if (row.sourcePieceQty && row.sourcePieceQty > 0) {
        const restoredPrice =
          row.sourcePiecePrice !== undefined
            ? row.sourcePiecePrice
            : totalSum > 0
              ? roundUnitPrice(totalSum / row.sourcePieceQty, nextUnit)
              : 0;
        updateRow(row.rowId, {
          unit: nextUnit,
          quantity: row.sourcePieceQty,
          unitPrice: restoredPrice,
          lineTotal: totalSum > 0 ? totalSum : roundMoney(restoredPrice * row.sourcePieceQty),
          calcOpen: false,
        });
        return;
      }

      if (row.packGrams && row.packGrams > 0) {
        const divisor = isSmallWeight(row.unit) ? row.packGrams : row.packGrams / 1000;
        const pieceQty = divisor > 0 ? roundQty(curQty / divisor) : 1;
        const piecePrice =
          pieceQty > 0 && totalSum > 0 ? roundUnitPrice(totalSum / pieceQty, nextUnit) : 0;
        updateRow(row.rowId, {
          unit: nextUnit,
          quantity: pieceQty,
          unitPrice: piecePrice,
          lineTotal: totalSum,
          calcOpen: false,
        });
        return;
      }
    }

    updateRow(row.rowId, {
      unit: nextUnit,
      unitPrice: roundUnitPrice(row.unitPrice, nextUnit),
    });
  };

  const handleApplyWeightCalc = (row: OcrReviewRow) => {
    const rawVal = parseFloat((row.calcWeight ?? '').replace(',', '.'));
    if (!Number.isFinite(rawVal) || rawVal <= 0) return;

    const wUnit = row.calcWeightUnit ?? 'г';
    const isPiece = row.unit === 'шт' || row.unit === 'уп';
    const basePieceQty = isPiece
      ? row.quantity > 0
        ? row.quantity
        : 1
      : row.sourcePieceQty && row.sourcePieceQty > 0
        ? row.sourcePieceQty
        : row.quantity > 0
          ? row.quantity
          : 1;

    const totalQty = roundQty(basePieceQty * rawVal);
    if (totalQty <= 0) return;

    const fallbackPrice = isPiece ? row.unitPrice : (row.sourcePiecePrice ?? row.unitPrice);
    const totalSum = row.lineTotal > 0 ? row.lineTotal : roundMoney(fallbackPrice * basePieceQty);
    const nextUnitPrice = roundUnitPrice(totalSum / totalQty, wUnit);
    const gramsOrMl =
      wUnit === 'кг' || wUnit === 'л' ? Math.round(rawVal * 1000) : Math.round(rawVal);

    const pieceUnit: 'шт' | 'уп' | undefined =
      row.unit === 'шт' || row.unit === 'уп' ? row.unit : undefined;

    updateRow(row.rowId, {
      unit: wUnit,
      quantity: totalQty,
      lineTotal: totalSum,
      unitPrice: nextUnitPrice,
      packGrams: gramsOrMl > 0 ? gramsOrMl : row.packGrams,
      sourcePieceUnit: pieceUnit ?? row.sourcePieceUnit,
      sourcePiecePrice: pieceUnit ? row.unitPrice : row.sourcePiecePrice,
      sourcePieceQty: pieceUnit ? basePieceQty : row.sourcePieceQty,
      calcOpen: false,
    });
  };

  const handleTogglePriceAsTotal = (checked: boolean) => {
    setTreatFilePriceAsTotal(checked);
    setReviewRows((prev) =>
      prev.map((row) => {
        const qty = row.quantity > 0 ? row.quantity : 1;
        if (checked) {
          const total = row.initialUnitPrice;
          return {
            ...row,
            lineTotal: total,
            unitPrice: roundUnitPrice(total / qty, row.unit),
          };
        }
        return {
          ...row,
          unitPrice: roundUnitPrice(row.initialUnitPrice, row.unit),
          lineTotal: row.initialLineTotal,
        };
      })
    );
  };

  const selectedCount = reviewRows.filter((r) => r.selected && r.name.trim().length > 0).length;

  const handleApplyPrices = (alsoCreateWriteOff: boolean) => {
    const selectedRows = reviewRows.filter((r) => r.selected && r.name.trim().length > 0);
    if (selectedRows.length === 0) return;

    const result = onApplyPriceUpdates({
      supplierName,
      invoiceNumber,
      invoiceDate,
      rows: selectedRows,
    });

    if (alsoCreateWriteOff && result.appliedProducts.length > 0) {
      const draftLines: DraftLine[] = result.appliedProducts.map(({ product, quantity }, idx) => ({
        key: `${product.id}-${Date.now()}-${idx}`,
        productId: product.id,
        productName: product.name,
        unit: product.unit,
        category: product.category,
        quantity,
        unitPrice: product.price,
      }));
      onTransferToWriteOff(draftLines);
      return;
    }

    setSuccessMsg(
      `Справочник обновлён: изменено цен — ${result.updatedCount}, добавлено новых товаров — ${result.addedCount}.`
    );
    setReviewRows([]);
    setPreviewUrl(null);
    setSelectedFileName(null);
  };

  const productMap = new Map(products.map((p) => [p.id, p]));

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
          Обновление цен по накладной (OCR / Файлы)
        </h1>
        <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
          Загрузите файл накладной (PDF, Excel, скан) или сделайте фото — система считает цены и сверит со справочником
        </p>
      </div>

      {/* Upload & Drag-and-Drop Card */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-4 sm:p-6 space-y-4">
        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`rounded-2xl border-2 border-dashed p-5 sm:p-7 text-center transition-all ${
            isDragging
              ? 'border-teal-600 bg-teal-50/70 scale-[1.005]'
              : 'border-slate-200 bg-slate-50/50 hover:border-teal-400 hover:bg-teal-50/20'
          }`}
        >
          <div className="max-w-md mx-auto space-y-3">
            <div className="inline-flex items-center justify-center gap-2 p-3 rounded-2xl bg-white shadow-xs border border-slate-200/80 text-teal-700">
              <FileText className="w-5 h-5 text-rose-500" />
              <FileSpreadsheet className="w-5 h-5 text-emerald-600" />
              <FileImage className="w-5 h-5 text-blue-500" />
              <Upload className="w-5 h-5 text-teal-700 ml-1" />
            </div>

            <div>
              <div className="text-sm sm:text-base font-bold text-slate-900">
                Перетащите файл накладной сюда или выберите на устройстве
              </div>
              <div className="text-xs text-slate-500 mt-1">
                Поддерживаются документы <strong>PDF</strong>, таблицы <strong>Excel (.xlsx, .xls)</strong>, <strong>CSV</strong>, а также фото и сканы (JPEG, PNG, WebP)
              </div>
            </div>

            <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-2.5">
              <button
                type="button"
                disabled={isProcessing}
                onClick={() => fileInputRef.current?.click()}
                className="w-full sm:w-auto min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 active:scale-[0.99] disabled:opacity-60 transition-all cursor-pointer shadow-xs"
              >
                <FileUp className="w-4 h-4 shrink-0" />
                <span>Добавить файл накладной</span>
              </button>

              <div className="flex items-center gap-2 w-full sm:w-auto">
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => cameraInputRef.current?.click()}
                  className="flex-1 sm:flex-none min-h-[46px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs sm:text-sm font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-60 cursor-pointer"
                  title="Сфотографировать камерой смартфона или планшета"
                >
                  <Camera className="w-4 h-4 shrink-0 text-slate-500" />
                  <span>Камера</span>
                </button>

                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => galleryInputRef.current?.click()}
                  className="flex-1 sm:flex-none min-h-[46px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs sm:text-sm font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-60 cursor-pointer"
                  title="Выбрать фотографию из галереи"
                >
                  <FileImage className="w-4 h-4 shrink-0 text-slate-500" />
                  <span>Галерея</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Hidden File Inputs */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.xlsx,.xls,.csv,image/jpeg,image/png,image/webp,image/*"
          onChange={handleFileChange}
          className="hidden"
        />
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={handleFileChange}
          className="hidden"
        />
        <input
          ref={galleryInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/*"
          onChange={handleFileChange}
          className="hidden"
        />

        {/* Selected file banner */}
        {selectedFileName && (
          <div className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 border border-slate-200/80 px-3.5 py-2.5 text-xs">
            <div className="flex items-center gap-2.5 min-w-0">
              {selectedFileType === 'excel' ? (
                <span className="p-1.5 rounded-lg bg-emerald-100 text-emerald-800">
                  <FileSpreadsheet className="w-4 h-4 shrink-0" />
                </span>
              ) : selectedFileType === 'pdf' ? (
                <span className="p-1.5 rounded-lg bg-rose-100 text-rose-800">
                  <FileText className="w-4 h-4 shrink-0" />
                </span>
              ) : (
                <span className="p-1.5 rounded-lg bg-blue-100 text-blue-800">
                  <FileImage className="w-4 h-4 shrink-0" />
                </span>
              )}
              <div className="min-w-0">
                <span className="font-semibold text-slate-900 truncate block">{selectedFileName}</span>
                {selectedFileSize && <span className="text-slate-400 text-[11px]">{selectedFileSize}</span>}
              </div>
            </div>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="text-teal-700 hover:text-teal-900 font-semibold underline underline-offset-2 shrink-0 cursor-pointer"
            >
              Заменить файл
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-slate-500">
          <div className="flex flex-wrap items-center gap-2">
            <span>Проверить без своего файла:</span>
            <button
              type="button"
              disabled={isProcessing}
              onClick={handleRunSampleExcel}
              className="font-semibold text-emerald-700 hover:text-emerald-800 underline underline-offset-4 disabled:opacity-50 cursor-pointer"
            >
              Образец Excel (.xlsx)
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              disabled={isProcessing}
              onClick={handleRunSampleInvoice}
              className="font-semibold text-teal-700 hover:text-teal-800 underline underline-offset-4 disabled:opacity-50 cursor-pointer"
            >
              Образец фото
            </button>
          </div>

          <button
            type="button"
            disabled={isProcessing}
            onClick={handleStartManualInvoice}
            className="inline-flex items-center gap-1 font-semibold text-slate-700 hover:text-teal-700 underline underline-offset-4 disabled:opacity-50 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Заполнить вручную</span>
          </button>
        </div>

        {isProcessing && (
          <div className="rounded-xl bg-teal-50/60 border border-teal-200 p-4 flex items-center gap-3">
            <Loader2 className="w-5 h-5 text-teal-700 animate-spin shrink-0" />
            <div>
              <div className="text-sm font-semibold text-slate-900">Считываем накладную...</div>
              <div className="text-xs text-slate-500">
                {selectedFileType === 'excel'
                  ? 'Извлекаем строки, колонки цен и количество из файла Excel'
                  : 'Распознаём текст документа, товарные позиции и цены'}
              </div>
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="rounded-2xl bg-rose-50 border border-rose-200/90 p-4 space-y-3">
            <div className="flex items-start gap-3 text-rose-900 text-xs sm:text-sm">
              <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <div className="flex-1 space-y-1">
                <div className="font-semibold text-rose-950">Не удалось распознать документ</div>
                <div className="text-rose-800 leading-relaxed">{errorMsg}</div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-rose-200/60">
              {lastFailedFile && (
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => processFile(lastFailedFile)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-rose-600 hover:bg-rose-700 active:bg-rose-800 text-white rounded-lg text-xs font-semibold shadow-xs transition-colors cursor-pointer disabled:opacity-50"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                  Повторить считывание
                </button>
              )}

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-rose-100/50 text-rose-900 border border-rose-300 rounded-lg text-xs font-medium transition-colors cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5 text-rose-700" />
                Выбрать другой файл
              </button>

              <button
                type="button"
                disabled={isProcessing}
                onClick={handleRunSampleExcel}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-lg text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                Проверить образец Excel (без нагрузки)
              </button>
            </div>
          </div>
        )}

        {successMsg && (
          <div className="rounded-xl bg-teal-50 border border-teal-200 p-3.5 text-xs sm:text-sm font-semibold text-teal-900 flex items-center gap-2">
            <Check className="w-4 h-4 text-teal-700 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}
      </div>

      {/* OCR Review Workspace */}
      {reviewRows.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {(previewUrl || selectedFileName) && (
            <div className="lg:col-span-4 bg-white rounded-2xl border border-slate-200/80 p-3.5 space-y-3">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
                <span>Документ накладной</span>
                {selectedFileType && (
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                      selectedFileType === 'excel'
                        ? 'bg-emerald-100 text-emerald-800'
                        : selectedFileType === 'pdf'
                          ? 'bg-rose-100 text-rose-800'
                          : 'bg-blue-100 text-blue-800'
                    }`}
                  >
                    {selectedFileType}
                  </span>
                )}
              </div>

              {previewUrl ? (
                <img
                  src={previewUrl}
                  alt="Загруженная накладная"
                  referrerPolicy="no-referrer"
                  className="w-full rounded-xl border border-slate-100 object-contain max-h-[380px] bg-slate-50"
                />
              ) : (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center space-y-2.5">
                  {selectedFileType === 'excel' ? (
                    <FileSpreadsheet className="w-12 h-12 text-emerald-600 mx-auto" />
                  ) : (
                    <FileText className="w-12 h-12 text-rose-600 mx-auto" />
                  )}
                  <div className="text-xs font-semibold text-slate-800 break-all">
                    {selectedFileName}
                  </div>
                  {selectedFileSize && (
                    <div className="text-[11px] text-slate-400 font-num">{selectedFileSize}</div>
                  )}
                  <div className="text-[11px] text-emerald-700 font-medium">
                    Позиции и цены успешно прочитаны
                  </div>
                </div>
              )}
            </div>
          )}

          <div className={`${(previewUrl || selectedFileName) ? 'lg:col-span-8' : 'lg:col-span-12'} bg-white rounded-2xl border border-slate-200/80 p-4 sm:p-5 space-y-4`}>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Поставщик</label>
                <input
                  type="text"
                  value={supplierName}
                  onChange={(e) => setSupplierName(e.target.value)}
                  placeholder="Не указан"
                  className="w-full min-h-[40px] rounded-lg border border-slate-200 px-3 text-xs sm:text-sm text-slate-900"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Номер документа</label>
                <input
                  type="text"
                  value={invoiceNumber}
                  onChange={(e) => setInvoiceNumber(e.target.value)}
                  placeholder="—"
                  className="w-full min-h-[40px] rounded-lg border border-slate-200 px-3 text-xs sm:text-sm text-slate-900"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Дата</label>
                <input
                  type="text"
                  value={invoiceDate}
                  onChange={(e) => setInvoiceDate(e.target.value)}
                  placeholder="—"
                  className="w-full min-h-[40px] rounded-lg border border-slate-200 px-3 text-xs sm:text-sm text-slate-900"
                />
              </div>
            </div>

            {ocrNote && (
              <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2 text-xs text-amber-900">
                Примечание распознавания: {ocrNote}
              </div>
            )}

            {reviewRows.some((r) => r.quantity > 1 && Math.abs(r.initialLineTotal - r.initialUnitPrice * r.quantity) < 0.5) && (
              <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50/80 px-3.5 py-2.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={treatFilePriceAsTotal}
                  onChange={(e) => handleTogglePriceAsTotal(e.target.checked)}
                  className="mt-0.5 w-4 h-4 accent-teal-700 rounded shrink-0"
                />
                <span>
                  В колонке «Цена» файла была указана <strong>общая сумма за весь приход</strong> — автоматически разделить её на количество для расчёта цены за 1 ед.
                </span>
              </label>
            )}

            <div className="divide-y divide-slate-100">
              {reviewRows.map((row) => {
                const matched = row.matchedProductId ? productMap.get(row.matchedProductId) : undefined;
                const priceDiff = matched ? roundUnitPrice(row.unitPrice - matched.price, row.unit) : 0;
                const pctDiff =
                  matched && matched.price > 0
                    ? Math.round((priceDiff / matched.price) * 1000) / 10
                    : 0;

                return (
                  <div key={row.rowId} className="py-3.5 space-y-2.5">
                    <div className="flex items-start gap-3">
                      <input
                        type="checkbox"
                        checked={row.selected}
                        onChange={(e) => updateRow(row.rowId, { selected: e.target.checked })}
                        aria-label={`Выбрать ${row.name}`}
                        className="mt-2.5 w-5 h-5 accent-teal-700 rounded shrink-0 cursor-pointer"
                      />

                      <div className="flex-1 min-w-0 space-y-2">
                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                          <div className="sm:col-span-5">
                            <label className="block text-[10px] font-semibold text-slate-400 mb-0.5">
                              Наименование
                            </label>
                            <input
                              type="text"
                              value={row.name}
                              onChange={(e) => updateRow(row.rowId, { name: e.target.value })}
                              className="w-full min-h-[42px] rounded-lg border border-slate-200 px-3 text-sm font-semibold text-slate-900"
                            />
                          </div>

                          <div className="sm:col-span-3 flex items-end gap-1.5">
                            <div className="flex-1 min-w-0">
                              <label className="block text-[10px] font-semibold text-slate-400 mb-0.5">
                                Пришло
                              </label>
                              <DecimalInput
                                value={row.quantity}
                                decimals={3}
                                placeholder="1"
                                ariaLabel="Количество"
                                onChange={(nextQty) => {
                                  const calcQty = nextQty > 0 ? nextQty : 0;
                                  const isPiece = row.unit === 'шт' || row.unit === 'уп';
                                  updateRow(row.rowId, {
                                    quantity: nextQty,
                                    unitPrice:
                                      treatFilePriceAsTotal && calcQty > 0
                                        ? roundUnitPrice(row.lineTotal / calcQty, row.unit)
                                        : row.unitPrice,
                                    lineTotal: treatFilePriceAsTotal
                                      ? row.lineTotal
                                      : roundMoney(row.unitPrice * calcQty),
                                    sourcePieceQty: isPiece ? nextQty : row.sourcePieceQty,
                                  });
                                }}
                                className="w-full min-h-[42px] rounded-lg border border-slate-200 px-2.5 font-num text-sm font-semibold text-slate-900"
                              />
                            </div>
                            <select
                              value={row.unit}
                              onChange={(e) =>
                                handleChangeRowUnit(row, e.target.value as UnitType)
                              }
                              aria-label="Единица измерения"
                              className="min-h-[42px] rounded-lg border border-slate-200 bg-white px-2 text-xs sm:text-sm text-slate-800"
                            >
                              {UNITS.map((u) => (
                                <option key={u} value={u}>
                                  {u}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-semibold text-slate-400 mb-0.5">
                              Цена за 1 {row.unit}
                            </label>
                            <div className="flex items-center gap-1">
                              <DecimalInput
                                value={row.unitPrice}
                                decimals={row.unit === 'г' || row.unit === 'мл' ? 4 : 2}
                                placeholder={row.unit === 'г' || row.unit === 'мл' ? '0.0000' : '0'}
                                ariaLabel={`Цена за 1 ${row.unit}`}
                                onChange={(nextUnitPrice) => {
                                  const calcQty = row.quantity > 0 ? row.quantity : 0;
                                  const pieceUnit: 'шт' | 'уп' | undefined =
                                    row.unit === 'шт' || row.unit === 'уп' ? row.unit : undefined;
                                  updateRow(row.rowId, {
                                    unitPrice: nextUnitPrice,
                                    lineTotal: roundMoney(nextUnitPrice * calcQty),
                                    sourcePieceUnit: pieceUnit,
                                    sourcePiecePrice: pieceUnit ? nextUnitPrice : undefined,
                                    sourcePieceQty: pieceUnit ? row.quantity : undefined,
                                  });
                                }}
                                className="w-full min-h-[42px] rounded-lg border border-slate-200 px-2.5 font-num text-sm font-bold text-slate-900"
                              />
                              <span className="text-xs text-slate-500 shrink-0">₽</span>
                            </div>
                          </div>

                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-semibold text-slate-400 mb-0.5">
                              Сумма общая
                            </label>
                            <div className="flex items-center gap-1">
                              <DecimalInput
                                value={row.lineTotal}
                                decimals={2}
                                placeholder="0"
                                ariaLabel="Сумма общая"
                                onChange={(nextTotal) => {
                                  const qty = row.quantity > 0 ? row.quantity : 1;
                                  const nextPrice = roundUnitPrice(nextTotal / qty, row.unit);
                                  const isPiece = row.unit === 'шт' || row.unit === 'уп';
                                  updateRow(row.rowId, {
                                    lineTotal: nextTotal,
                                    unitPrice: nextPrice,
                                    sourcePiecePrice: isPiece ? nextPrice : row.sourcePiecePrice,
                                  });
                                }}
                                className="w-full min-h-[42px] rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 font-num text-sm font-semibold text-slate-800"
                              />
                              <span className="text-xs text-slate-500 shrink-0">₽</span>
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2 flex-wrap">
                            <select
                              value={row.matchedProductId}
                              onChange={(e) => updateRow(row.rowId, { matchedProductId: e.target.value })}
                              className="min-h-[38px] rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-800 max-w-full"
                            >
                              <option value="">+ Добавить как новый продукт</option>
                              {products.map((p) => (
                                <option key={p.id} value={p.id}>
                                  Обновить: {p.name} ({formatUnitPriceRub(p.price, p.unit)}/{p.unit})
                                </option>
                              ))}
                            </select>

                            {!row.matchedProductId && (
                              <select
                                value={row.newCategory}
                                onChange={(e) =>
                                  updateRow(row.rowId, { newCategory: e.target.value as CategoryType })
                                }
                                className="min-h-[38px] rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700"
                              >
                                {CATEGORIES.map((c) => (
                                  <option key={c} value={c}>
                                    {c}
                                  </option>
                                ))}
                              </select>
                            )}

                            <button
                              type="button"
                              onClick={() => updateRow(row.rowId, { calcOpen: !row.calcOpen })}
                              title="Пересчитать по весу 1 упаковки/штуки"
                              className="min-h-[38px] inline-flex items-center gap-1 px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 cursor-pointer"
                            >
                              <Scale className="w-3.5 h-3.5 shrink-0" />
                              <span>По весу 1 шт</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => deleteRow(row.rowId)}
                              aria-label={`Удалить позицию ${row.name || ''}`}
                              className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>

                          {matched ? (
                            <div className="flex items-center gap-1.5 font-num shrink-0 flex-wrap">
                              <span className="text-slate-500">
                                Было {formatUnitPriceRub(matched.price, matched.unit)} / {matched.unit}
                              </span>
                              <span aria-hidden="true">→</span>
                              {matched.unit !== row.unit ? (
                                <span className="text-teal-700 font-semibold">
                                  Ед.: {matched.unit} → {row.unit} ({formatUnitPriceRub(row.unitPrice, row.unit)})
                                </span>
                              ) : priceDiff === 0 ? (
                                <span className="text-slate-700 font-semibold">Без изменений</span>
                              ) : (
                                <span
                                  className={`inline-flex items-center gap-0.5 font-semibold ${
                                    priceDiff > 0 ? 'text-amber-700' : 'text-teal-700'
                                  }`}
                                >
                                  {priceDiff > 0 ? (
                                    <ArrowUpRight className="w-3.5 h-3.5" />
                                  ) : (
                                    <ArrowDownRight className="w-3.5 h-3.5" />
                                  )}
                                  {priceDiff > 0 ? `+${priceDiff}` : priceDiff} ₽ ({pctDiff > 0 ? `+${pctDiff}` : pctDiff}%)
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-teal-700 font-semibold shrink-0">
                              Будет создан в справочнике
                            </span>
                          )}
                        </div>

                        {row.calcOpen && (() => {
                          const wUnit = row.calcWeightUnit ?? 'г';
                          const rawVal = parseFloat((row.calcWeight ?? '').replace(',', '.'));
                          const isPiece = row.unit === 'шт' || row.unit === 'уп';
                          const baseQty = isPiece
                            ? row.quantity > 0
                              ? row.quantity
                              : 1
                            : row.sourcePieceQty && row.sourcePieceQty > 0
                              ? row.sourcePieceQty
                              : row.quantity > 0
                                ? row.quantity
                                : 1;
                          const totalSum =
                            row.lineTotal > 0
                              ? row.lineTotal
                              : roundMoney((isPiece ? row.unitPrice : (row.sourcePiecePrice ?? row.unitPrice)) * baseQty);
                          const previewPrice =
                            Number.isFinite(rawVal) && rawVal > 0 && baseQty > 0 && totalSum > 0
                              ? roundUnitPrice(totalSum / (baseQty * rawVal), wUnit)
                              : null;

                          return (
                            <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3 py-2 flex flex-wrap items-center gap-2 text-xs">
                              <span className="text-slate-600 font-medium">
                                Сколько в 1 {row.sourcePieceUnit ?? row.unit}:
                              </span>
                              <input
                                type="text"
                                inputMode="decimal"
                                placeholder="Напр. 400"
                                value={row.calcWeight ?? ''}
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  if (raw === '' || /^\d*[.,]?\d{0,3}$/.test(raw)) {
                                    updateRow(row.rowId, { calcWeight: raw });
                                  }
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    handleApplyWeightCalc(row);
                                  }
                                }}
                                className="w-24 min-h-[34px] rounded-lg border border-slate-300 bg-white px-2.5 font-num text-xs font-semibold text-slate-900"
                              />
                              <select
                                value={wUnit}
                                onChange={(e) =>
                                  updateRow(row.rowId, {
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
                              {previewPrice !== null && (
                                <span className="font-num font-semibold text-teal-700">
                                  = {formatUnitPriceRub(previewPrice, wUnit)} / {wUnit}
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => handleApplyWeightCalc(row)}
                                className="min-h-[34px] px-3 rounded-lg bg-teal-700 text-xs font-semibold text-white hover:bg-teal-800 cursor-pointer"
                              >
                                Пересчитать
                              </button>
                              <button
                                type="button"
                                onClick={() => updateRow(row.rowId, { calcOpen: false })}
                                className="min-h-[34px] px-2.5 rounded-lg text-xs text-slate-600 hover:bg-slate-200/60 cursor-pointer"
                              >
                                Отмена
                              </button>
                            </div>
                          );
                        })()}

                        {matched && row.name.trim().toLowerCase() !== matched.name.toLowerCase() && (
                          <div className="text-[11px] text-teal-700">
                            Название «{row.name.trim()}» сохранится для этого товара — в будущих накладных цена обновится автоматически
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              onClick={handleAddBlankRow}
              className="w-full min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-300 bg-slate-50/50 text-xs font-semibold text-slate-700 hover:bg-slate-100 hover:border-slate-400 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Добавить позицию</span>
            </button>

            <div className="pt-2 flex flex-col sm:flex-row gap-2.5">
              <button
                type="button"
                disabled={selectedCount === 0}
                onClick={() => handleApplyPrices(false)}
                className="flex-1 min-h-[48px] rounded-xl bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-45 cursor-pointer"
              >
                Обновить справочник ({selectedCount})
              </button>
              <button
                type="button"
                disabled={selectedCount === 0}
                onClick={() => handleApplyPrices(true)}
                className="flex-1 min-h-[48px] rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-45 cursor-pointer"
              >
                Обновить и сразу списать
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Recent OCR Logs */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-900">История загруженных накладных</h2>
          <span className="text-xs font-num text-slate-500">{ocrLogs.length}</span>
        </div>

        {ocrLogs.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-500 flex flex-col items-center gap-2">
            <ScanLine className="w-6 h-6 text-slate-300" />
            <span>Здесь появятся распознанные накладные и количество обновлённых цен.</span>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {ocrLogs.slice(0, 10).map((log) => (
              <li key={log.id} className="py-2.5 flex items-center justify-between gap-3 text-xs sm:text-sm">
                <div className="min-w-0">
                  <div className="font-semibold text-slate-900 truncate">
                    {log.supplierName || 'Накладная'}
                    {log.invoiceNumber ? ` № ${log.invoiceNumber}` : ''}
                  </div>
                  <div className="text-xs text-slate-500">
                    {formatDateTimeRu(log.scannedAt)}
                    {log.invoiceDate ? ` · Док. от ${log.invoiceDate}` : ''}
                  </div>
                </div>
                <div className="text-right font-num text-xs text-slate-700 shrink-0">
                  <div>Обновлено: {log.updatedCount}</div>
                  {log.addedCount > 0 && <div className="text-teal-700">Новых: {log.addedCount}</div>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};
