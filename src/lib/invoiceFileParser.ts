import * as XLSX from 'xlsx';
import type { OcrExtractedItem, OcrResponsePayload, UnitType } from '../types';
import { roundMoney, roundQty } from './utils';

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  const len = bytes.byteLength;
  const chunkSize = 0x8000;
  for (let i = 0; i < len; i += chunkSize) {
    binary += String.fromCharCode.apply(
      null,
      Array.from(bytes.subarray(i, Math.min(i + chunkSize, len)))
    );
  }
  return btoa(binary);
}

export function isExcelFile(file: File): boolean {
  const name = file.name.toLowerCase();
  return (
    name.endsWith('.xlsx') ||
    name.endsWith('.xls') ||
    name.endsWith('.csv') ||
    file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    file.type === 'application/vnd.ms-excel' ||
    file.type === 'text/csv'
  );
}

export function isPdfFile(file: File): boolean {
  const name = file.name.toLowerCase();
  return name.endsWith('.pdf') || file.type === 'application/pdf';
}

function parseRuNumber(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : NaN;
  }
  let s = String(raw ?? '')
    .replace(/[\s\u00A0\u202F]/g, '')
    .trim();
  if (!s) return NaN;

  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma !== -1 && lastDot !== -1) {
    if (lastComma > lastDot) {
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
  } else if (lastComma !== -1) {
    s = s.replace(',', '.');
  }

  s = s.replace(/[^\d.-]/g, '');
  if (!s || s === '-' || s === '.') return NaN;
  const num = Number(s);
  return Number.isFinite(num) ? num : NaN;
}

function detectUnitFromText(raw: string): UnitType | null {
  const s = raw.toLowerCase().trim();
  if (!s) return null;
  if (/(?:^|[\s\d.,(/])(кг|кило|килограмм\w*|kg)(?:$|[\s.),/])/i.test(s)) return 'кг';
  if (/(?:^|[\s\d.,(/])(мл|миллилитр\w*|ml)(?:$|[\s.),/])/i.test(s)) return 'мл';
  if (/(?:^|[\s\d.,(/])(г|гр|грамм\w*|g)(?:$|[\s.),/])/i.test(s)) return 'г';
  if (/(?:^|[\s\d.,(/])(л|литр\w*|l)(?:$|[\s.),/])/i.test(s)) return 'л';
  if (/(?:^|[\s\d.,(/])(уп|упак\w*|кор\w*|пач\w*|ящ\w*|бут\w*|бан\w*|лот\w*|подл\w*|конт\w*|туб\w*|ведр\w*|вак\w*|pack\w*)(?:$|[\s.),/])/i.test(s)) return 'уп';
  if (/(?:^|[\s\d.,(/])(шт|штук\w*|pcs)(?:$|[\s.),/])/i.test(s)) return 'шт';
  return null;
}

const NAME_HEADER_RE = /наименован|товар|номенклатур|продукт|материал|позици|назван|наим/i;
const QTY_HEADER_RE =
  /кол-?во|количеств|к-?во|объем|объём|вес|масса|нетто|пришл|приход|поступ|отгруз|получен|факт|qty|weight|count/i;
const UNIT_HEADER_RE = /(^ед(\.|\s|$)|ед\.?\s*изм|единиц|измер|\bunit\b)/i;
const TOTAL_HEADER_RE =
  /цена\s*общ|общ\w*\s*(цен|стоим)|сумм|всего|итого|к\s*оплат|\btotal\b|\bamount\b|\bsum\b/i;
const COST_WORD_RE = /стоимост/i;
const PER_UNIT_QUALIFIER_RE = /за\s*(ед|1|кг|г|шт|л|мл|уп)/i;
const UNIT_PRICE_HEADER_RE = /(цена|тариф|отпускн|прайс|price|стоимост\w*\s*за\s*(ед|1|кг|шт|л))/i;

export async function parseExcelInvoiceFile(file: File): Promise<OcrResponsePayload> {
  const buffer = await file.arrayBuffer();
  const wb = XLSX.read(buffer, { type: 'array' });
  let bestItems: OcrExtractedItem[] = [];
  let supplierName = '';
  let invoiceNumber = '';
  let invoiceDate = '';
  let autoDividedCount = 0;

  for (const sheetName of wb.SheetNames) {
    const sheet = wb.Sheets[sheetName];
    if (!sheet) continue;
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' });
    if (!rows || rows.length === 0) continue;

    // Search top rows for metadata (supplier, number, date)
    for (let r = 0; r < Math.min(rows.length, 25); r++) {
      const lineStr = (rows[r] || []).map((c) => String(c ?? '')).join(' ');
      const suppMatch = lineStr.match(/(?:поставщик|продавец|организация)\s*[:\-–]?\s*([^\d\n,]{3,60})/i);
      if (suppMatch && !supplierName) {
        supplierName = suppMatch[1].replace(/накладная|упд|счет/gi, '').trim();
      }

      const numMatch = lineStr.match(/(?:накладная|упд|счет|заказ)\s*(?:№|номер)?\s*([a-zA-Z0-9\-_/]+)/i);
      if (numMatch && !invoiceNumber) {
        invoiceNumber = numMatch[1].trim();
      }

      const dateMatch = lineStr.match(/(\d{1,2}[./\-]\d{1,2}[./\-]\d{2,4})/);
      if (dateMatch && !invoiceDate) {
        invoiceDate = dateMatch[1];
      }
    }

    // Find table header row
    let headerRowIdx = -1;
    let nameCol = -1;
    let qtyCol = -1;
    let unitCol = -1;
    let unitPriceCol = -1;
    let totalPriceCol = -1;
    let headerQtyUnit: UnitType | null = null;

    for (let r = 0; r < Math.min(rows.length, 35); r++) {
      const row = (rows[r] || []).map((c) => String(c ?? '').toLowerCase().trim());
      const nIdx = row.findIndex((c) => NAME_HEADER_RE.test(c));
      if (nIdx === -1) continue;

      let uPriceIdx = -1;
      let tPriceIdx = -1;

      for (let colIdx = 0; colIdx < row.length; colIdx++) {
        if (colIdx === nIdx) continue;
        const cell = row[colIdx];
        if (!cell) continue;

        const isExplicitTotal =
          TOTAL_HEADER_RE.test(cell) ||
          (COST_WORD_RE.test(cell) && !PER_UNIT_QUALIFIER_RE.test(cell));

        if (isExplicitTotal) {
          if (tPriceIdx === -1) tPriceIdx = colIdx;
          continue;
        }

        if (UNIT_PRICE_HEADER_RE.test(cell)) {
          if (uPriceIdx === -1) uPriceIdx = colIdx;
        }
      }

      if (uPriceIdx !== -1 || tPriceIdx !== -1) {
        headerRowIdx = r;
        nameCol = nIdx;
        unitPriceCol = uPriceIdx;
        totalPriceCol = tPriceIdx;
        qtyCol = row.findIndex(
          (c, idx) => idx !== nIdx && idx !== uPriceIdx && idx !== tPriceIdx && QTY_HEADER_RE.test(c)
        );
        unitCol = row.findIndex(
          (c, idx) =>
            idx !== nIdx &&
            idx !== uPriceIdx &&
            idx !== tPriceIdx &&
            idx !== qtyCol &&
            UNIT_HEADER_RE.test(c)
        );
        if (qtyCol !== -1) {
          headerQtyUnit = detectUnitFromText(row[qtyCol] || '');
        }
        break;
      }
    }

    // Fallback for headerless simple tables like: [Наименование | Кол-во | Сумма/Цена]
    if (headerRowIdx === -1) {
      for (let r = 0; r < rows.length; r++) {
        const row = rows[r] || [];
        const nonEmptyCols = row
          .map((val, idx) => ({ idx, str: String(val ?? '').trim(), num: parseRuNumber(val) }))
          .filter((c) => c.str.length > 0);

        if (nonEmptyCols.length < 2) continue;
        const firstText = nonEmptyCols.find((c) => Number.isNaN(c.num) && /[а-яёa-z]{2,}/i.test(c.str));
        const numCols = nonEmptyCols.filter((c) => !Number.isNaN(c.num) && c.num > 0);

        if (firstText && numCols.length >= 2) {
          const rawName = firstText.str;
          if (/^(итого|всего|подпись|руководитель|главный|в том числе|ндс|склад)/i.test(rawName)) {
            continue;
          }
          const qtyCandidate = numCols[0];
          const priceCandidate = numCols[numCols.length - 1];
          const unitFromQty = detectUnitFromText(qtyCandidate.str) ?? 'кг';
          const roundedQty = roundQty(qtyCandidate.num);
          const roundedPrice = roundMoney(priceCandidate.num);

          bestItems.push({
            name: rawName,
            quantity: roundedQty,
            unit: unitFromQty,
            unitPrice: roundedPrice,
            lineTotal: roundMoney(roundedQty * roundedPrice),
          });
        }
      }
      if (bestItems.length > 0) break;
      continue;
    }

    if (headerRowIdx !== -1 && nameCol !== -1 && (unitPriceCol !== -1 || totalPriceCol !== -1)) {
      for (let r = headerRowIdx + 1; r < rows.length; r++) {
        const row = rows[r] || [];
        const rawName = String(row[nameCol] ?? '').trim();
        if (
          !rawName ||
          /^(итого|всего|подпись|руководитель|главный|в том числе|ндс|склад)/i.test(rawName)
        ) {
          continue;
        }

        const rawUnitPrice = unitPriceCol !== -1 ? parseRuNumber(row[unitPriceCol]) : NaN;
        const rawTotalPrice = totalPriceCol !== -1 ? parseRuNumber(row[totalPriceCol]) : NaN;

        const hasUnitPrice = Number.isFinite(rawUnitPrice) && rawUnitPrice > 0;
        const hasTotalPrice = Number.isFinite(rawTotalPrice) && rawTotalPrice > 0;
        if (!hasUnitPrice && !hasTotalPrice) continue;

        let quantity = 1;
        let inlineQtyUnit: UnitType | null = null;
        if (qtyCol !== -1) {
          const rawQtyCell = row[qtyCol];
          const qVal = parseRuNumber(rawQtyCell);
          if (Number.isFinite(qVal) && qVal > 0) {
            quantity = qVal;
          }
          inlineQtyUnit = detectUnitFromText(String(rawQtyCell ?? ''));
        } else if (hasUnitPrice && hasTotalPrice && rawTotalPrice >= rawUnitPrice) {
          const inferredQty = rawTotalPrice / rawUnitPrice;
          if (Number.isFinite(inferredQty) && inferredQty > 0) {
            quantity = inferredQty;
          }
        }

        let unit: UnitType = inlineQtyUnit ?? headerQtyUnit ?? 'кг';
        if (unitCol !== -1) {
          const uVal = String(row[unitCol] ?? '').toLowerCase().trim();
          const detected = detectUnitFromText(uVal);
          if (detected) {
            unit = detected;
          } else if (/кг|кило/i.test(uVal)) unit = 'кг';
          else if (/^г$|грамм/i.test(uVal)) unit = 'г';
          else if (/^л$|литр/i.test(uVal)) unit = 'л';
          else if (/мл/i.test(uVal)) unit = 'мл';
          else if (/уп|пач|кор|ящ|бут|бан|лот/i.test(uVal)) unit = 'уп';
          else if (/шт/i.test(uVal)) unit = 'шт';
        }

        const roundedQty = roundQty(quantity);
        let finalUnitPrice: number;
        let finalLineTotal: number;

        if (hasUnitPrice && hasTotalPrice) {
          finalUnitPrice = roundMoney(rawUnitPrice);
          finalLineTotal = roundMoney(rawTotalPrice);
        } else if (hasTotalPrice) {
          finalLineTotal = roundMoney(rawTotalPrice);
          finalUnitPrice = roundedQty > 0 ? roundMoney(rawTotalPrice / roundedQty) : finalLineTotal;
          if (roundedQty !== 1) {
            autoDividedCount += 1;
          }
        } else {
          finalUnitPrice = roundMoney(rawUnitPrice);
          finalLineTotal = roundMoney(roundedQty * finalUnitPrice);
        }

        bestItems.push({
          name: rawName,
          quantity: roundedQty,
          unit,
          unitPrice: finalUnitPrice,
          lineTotal: finalLineTotal,
        });
      }
      if (bestItems.length > 0) break;
    }
  }

  if (bestItems.length === 0) {
    throw new Error(
      'В файле Excel не удалось распознать таблицу с колонками «Наименование» и «Цена» / «Сумма». Проверьте заголовки колонок.'
    );
  }

  const noteParts = [`Файл Excel обработан: извлечено ${bestItems.length} позиций`];
  if (autoDividedCount > 0) {
    noteParts.push(`цена за 1 ед. рассчитана из общей суммы для ${autoDividedCount} поз.`);
  }

  return {
    supplierName,
    invoiceNumber,
    invoiceDate: invoiceDate || new Date().toLocaleDateString('ru-RU'),
    note: noteParts.join(' · '),
    items: bestItems,
  };
}

export function generateSampleExcelInvoice(): File {
  const wsData = [
    ['Поставщик: ООО «БайкалПродСнаб»', '', '', 'Накладная № 309 от ' + new Date().toLocaleDateString('ru-RU')],
    ['Адрес: г. Иркутск, ул. Трактовая, 18', '', '', 'Телефон: +7 (3952) 70-80-90'],
    [],
    ['№', 'Наименование товара', 'Ед. изм.', 'Количество', 'Цена за ед. (руб.)', 'Сумма (руб.)'],
    [1, 'Филе индейки охлаждённое', 'кг', 15.5, 490.00, 7595.00],
    [2, 'Картофель мытый отборный', 'кг', 40.0, 48.00, 1920.00],
    [3, 'Масло сливочное 82.5% 180г', 'шт', 20.0, 195.00, 3900.00],
    [4, 'Сыр Российский 50%', 'кг', 8.2, 640.00, 5248.00],
    [5, 'Огурцы гладкие тепличные', 'кг', 12.0, 160.00, 1920.00],
    [],
    ['Итого к оплате:', '', '', '', '', 20583.00],
  ];

  const ws = XLSX.utils.aoa_to_sheet(wsData);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Накладная');
  const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  return new File([wbout], 'Образец_Накладная_БайкалПродСнаб.xlsx', {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}
