import type { CategoryType, Product, UnitType } from '../types';

export function formatRub(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: safe % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(safe) + ' ₽';
}

export function roundUnitPrice(val: number, unit: UnitType): number {
  if (!Number.isFinite(val) || val < 0) return 0;
  if (unit === 'г' || unit === 'мл') {
    return Math.round(val * 10000) / 10000;
  }
  return Math.round(val * 100) / 100;
}

export function formatUnitPriceRub(price: number, unit: UnitType): string {
  const safe = Number.isFinite(price) ? price : 0;
  const maxDigits = unit === 'г' || unit === 'мл' ? 4 : 2;
  return (
    new Intl.NumberFormat('ru-RU', {
      minimumFractionDigits: safe % 1 === 0 ? 0 : Math.min(2, maxDigits),
      maximumFractionDigits: maxDigits,
    }).format(safe) + ' ₽'
  );
}

export function formatQty(qty: number): string {
  const safe = Number.isFinite(qty) ? qty : 0;
  return new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 3,
  }).format(safe);
}

export function getTodayDateKey(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatDateTimeRu(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('ru-RU', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDateShortRu(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  const date = new Date(y, m - 1, d);
  return date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

export function formatDateLongRu(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  const date = new Date(y, m - 1, d);
  return date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
}

export function formatTimeRu(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

export function roundMoney(val: number): number {
  return Math.round(val * 100) / 100;
}

export function roundQty(val: number): number {
  return Math.round(val * 1000) / 1000;
}

export interface ParsedPackWeight {
  /** Weight/volume of 1 piece/pack normalized into targetUnit ('кг' or 'л') */
  perPackBase: number;
  /** Weight/volume of 1 piece/pack in grams or milliliters */
  gramsOrMl: number;
  /** Target base unit */
  targetUnit: 'кг' | 'л';
  /** Human-readable matched label, e.g. "180 г" or "0.5 кг" */
  displayLabel: string;
}

/**
 * Extracts net pack weight/volume from a product name, e.g.:
 * "Масло сливочное 180г" -> 0.18 кг (180 г)
 * "Сливки 500 мл" -> 0.5 л (500 мл)
 * "Сыр фасованный 2х200г" -> 0.4 кг (400 г)
 * Safely ignores percentages like "82.5%" or city abbreviations like "г. Иркутск".
 */
export function extractPackWeightFromName(name: string): ParsedPackWeight | null {
  const s = name.toLowerCase().replace(/ё/g, 'е').trim();
  if (!s) return null;

  // 1. Check multipack patterns first: e.g., 2x200г, 6*150мл, 3 х 0.5 кг
  const multiMatch = s.match(
    /(?:^|[^0-9.,]|[а-яёa-z]\.)(\d+(?:[.,]\d+)?)\s*[xх*×]\s*(\d+(?:[.,]\d+)?)\s*(кг|kg|гр|г|грамм\w*|мл|ml|литр\w*|л)(?=$|[^а-яёa-z%])/i
  );
  if (multiMatch) {
    const count = Number(multiMatch[1].replace(',', '.'));
    const partVal = Number(multiMatch[2].replace(',', '.'));
    const rawUnit = multiMatch[3].toLowerCase();
    if (Number.isFinite(count) && Number.isFinite(partVal) && count > 0 && count <= 100 && partVal > 0) {
      return normalizeExtractedWeight(count * partVal, rawUnit);
    }
  }

  // 2. Single pack weight/volume: e.g., 180г, Бекон400г, фас.400г, 0.5 кг, 500мл, 1,5 л, 400г/уп
  // Match all occurrences and prefer the last valid weight token (often at end of product name)
  const singleRe =
    /(?:^|[^0-9.,]|[а-яёa-z]\.)(\d+(?:[.,]\d+)?)\s*(кг|kg|гр|г|грамм\w*|мл|ml|литр\w*|л)(?=$|[^а-яёa-z%])/gi;
  let lastMatch: RegExpExecArray | null = null;
  let m: RegExpExecArray | null;
  while ((m = singleRe.exec(s)) !== null) {
    // Avoid matching something immediately followed by % or numeric ranges/dates like "12.05.2026"
    const endIdx = m.index + m[0].length;
    const nextChar = s[endIdx] ?? '';
    if (nextChar === '%') continue;
    // Skip year-like numbers followed by "г" (e.g., "2026 г." or "2025 г")
    const valCheck = Number(m[1].replace(',', '.'));
    if (m[2].toLowerCase().startsWith('г') && valCheck >= 1990 && valCheck <= 2100 && Number.isInteger(valCheck)) {
      continue;
    }
    lastMatch = m;
  }

  if (!lastMatch) return null;
  const value = Number(lastMatch[1].replace(',', '.'));
  const rawUnit = lastMatch[2].toLowerCase();
  if (!Number.isFinite(value) || value <= 0 || value > 50000) return null;

  return normalizeExtractedWeight(value, rawUnit);
}

function normalizeExtractedWeight(value: number, rawUnit: string): ParsedPackWeight | null {
  const isKg = rawUnit === 'кг' || rawUnit === 'kg';
  const isGram = !isKg && (rawUnit === 'г' || rawUnit === 'гр' || rawUnit.startsWith('грамм'));
  const isMl = rawUnit === 'мл' || rawUnit === 'ml';
  const isLiter = !isMl && (rawUnit === 'л' || rawUnit.startsWith('литр'));

  if (isKg) {
    const perPackBase = roundQty(value);
    const gramsOrMl = Math.round(perPackBase * 1000);
    if (perPackBase <= 0 || gramsOrMl > 100000) return null;
    return { perPackBase, gramsOrMl, targetUnit: 'кг', displayLabel: `${value} кг` };
  }
  if (isGram) {
    const gramsOrMl = Math.round(value);
    const perPackBase = roundQty(value / 1000);
    if (perPackBase <= 0 || gramsOrMl > 100000) return null;
    return { perPackBase, gramsOrMl, targetUnit: 'кг', displayLabel: `${gramsOrMl} г` };
  }
  if (isLiter) {
    const perPackBase = roundQty(value);
    const gramsOrMl = Math.round(perPackBase * 1000);
    if (perPackBase <= 0 || gramsOrMl > 100000) return null;
    return { perPackBase, gramsOrMl, targetUnit: 'л', displayLabel: `${value} л` };
  }
  if (isMl) {
    const gramsOrMl = Math.round(value);
    const perPackBase = roundQty(value / 1000);
    if (perPackBase <= 0 || gramsOrMl > 100000) return null;
    return { perPackBase, gramsOrMl, targetUnit: 'л', displayLabel: `${gramsOrMl} мл` };
  }
  return null;
}

const SYNONYM_CANONICAL: Record<string, string> = {
  грудк: 'фил',
  грудин: 'фил',
  филе: 'фил',
  помидор: 'томат',
  томат: 'томат',
  картошк: 'картоф',
  картоф: 'картоф',
  яиц: 'яйц',
  яйц: 'яйц',
  кур: 'куриц',
  курин: 'куриц',
  куриц: 'куриц',
  цыплен: 'куриц',
  цыплят: 'куриц',
  говяж: 'говядин',
  говядин: 'говядин',
  свин: 'свинин',
  свинин: 'свинин',
  подсолнеч: 'подсолн',
  подсолн: 'подсолн',
  сливочн: 'сливоч',
};

function canonicalizeToken(token: string): string {
  for (const [prefix, mapped] of Object.entries(SYNONYM_CANONICAL)) {
    if (token.startsWith(prefix)) return mapped;
  }
  return token.length > 4 ? token.slice(0, token.length - 1) : token;
}

function tokenizeRu(input: string): string[] {
  return input
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9\s]/gi, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2)
    .map(canonicalizeToken);
}

export function guessCategoryByName(name: string): CategoryType {
  const n = name.toLowerCase().replace(/ё/g, 'е');
  if (/(куриц|курин|филе|грудк|бедр|голен|индейк|говяд|свин|фарш|колбас|сосиск|ветчин|бекон|рыб|лосос|семг|форел|треск|минта|сельд|кревет|мяс|утк|печен)/.test(n)) {
    return 'Мясо и птица';
  }
  if (/(картоф|картошк|лук|морков|свекл|капуст|огур|помидор|томат|перец болг|чеснок|зелен|укроп|петруш|яблок|банан|лимон|апельсин|груш|кабач|баклажан|гриб|шампиньон|салат|овощ|фрукт)/.test(n)) {
    return 'Овощи и фрукты';
  }
  if (/(молок|сметан|сыр|творог|кефир|йогурт|сливк|масло слив|ряженк|яйц|яиц)/.test(n)) {
    return 'Молочные';
  }
  if (/(чай|кофе|сок|вода|лимонад|морс|компот|напит|какао)/.test(n)) {
    return 'Напитки';
  }
  if (/(соль|перец|спец|приправ|соус|майонез|кетчуп|горчиц|уксус|кориц|паприк|лавро|базилик|орегано|томатн.*паст|паста томат)/.test(n)) {
    return 'Специи и соусы';
  }
  if (/(мука|сахар|крупа|греч|рис|пшен|овсян|геркул|макарон|спагетти|вермишел|хлеб|батон|масло подсол|оливков|горох|фасол|консерв|дрожж)/.test(n)) {
    return 'Бакалея';
  }
  return 'Бакалея';
}

export function matchProductByName(ocrName: string, products: Product[]): Product | null {
  const normalizedTarget = ocrName.toLowerCase().replace(/ё/g, 'е').trim();
  if (!normalizedTarget) return null;

  // 1. Exact match against product name or saved invoice aliases
  for (const p of products) {
    const candidates = [p.name, ...(p.aliases ?? [])];
    for (const candidate of candidates) {
      if (candidate.toLowerCase().replace(/ё/g, 'е').trim() === normalizedTarget) {
        return p;
      }
    }
  }

  const targetTokens = tokenizeRu(ocrName);
  if (targetTokens.length === 0) return null;

  let bestProduct: Product | null = null;
  let bestScore = 0;

  for (const p of products) {
    const candidates = [p.name, ...(p.aliases ?? [])];
    for (const candidate of candidates) {
      const pTokens = tokenizeRu(candidate);
      if (pTokens.length === 0) continue;

      let overlap = 0;
      for (const t of targetTokens) {
        if (pTokens.some((pt) => pt.startsWith(t) || t.startsWith(pt))) {
          overlap += 1;
        }
      }

      const score = overlap / Math.max(targetTokens.length, pTokens.length);
      if (score > bestScore && score >= 0.4) {
        bestScore = score;
        bestProduct = p;
      }
    }
  }

  return bestProduct;
}

export async function compressImageToBase64(file: File): Promise<{ base64: string; mimeType: string; previewUrl: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Не удалось прочитать файл изображения.'));
    reader.onload = () => {
      const dataUrl = reader.result as string;
      const img = new Image();
      img.onerror = () => reject(new Error('Файл не является корректным изображением.'));
      img.onload = () => {
        const MAX_DIM = 1600;
        let width = img.naturalWidth;
        let height = img.naturalHeight;

        if (width > MAX_DIM || height > MAX_DIM) {
          if (width >= height) {
            height = Math.round((height * MAX_DIM) / width);
            width = MAX_DIM;
          } else {
            width = Math.round((width * MAX_DIM) / height);
            height = MAX_DIM;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          const clean = dataUrl.split(',')[1] ?? '';
          resolve({ base64: clean, mimeType: file.type || 'image/jpeg', previewUrl: dataUrl });
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        const compressedUrl = canvas.toDataURL('image/jpeg', 0.86);
        const base64 = compressedUrl.split(',')[1] ?? '';
        resolve({
          base64,
          mimeType: 'image/jpeg',
          previewUrl: compressedUrl,
        });
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

export function generateSampleInvoiceFile(): Promise<File> {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement('canvas');
    canvas.width = 920;
    canvas.height = 760;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      reject(new Error('Canvas unavailable'));
      return;
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 26px sans-serif';
    ctx.fillText('ТОВАРНАЯ НАКЛАДНАЯ № ТН-0482', 48, 64);

    ctx.font = '18px sans-serif';
    ctx.fillStyle = '#334155';
    ctx.fillText('Поставщик: ООО «АгроПродукт-Опт»', 48, 106);
    ctx.fillText('Дата: 06.12.2026   Получатель: Столовая персонала', 48, 136);

    // Table header
    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 2;
    ctx.strokeRect(48, 170, 824, 46);
    ctx.fillStyle = '#F1F5F9';
    ctx.fillRect(49, 171, 822, 44);

    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 17px sans-serif';
    ctx.fillText('№', 62, 199);
    ctx.fillText('Наименование товара', 105, 199);
    ctx.fillText('Кол-во', 480, 199);
    ctx.fillText('Ед.', 575, 199);
    ctx.fillText('Цена, ₽', 645, 199);
    ctx.fillText('Сумма, ₽', 755, 199);

    const rows = [
      ['1', 'Куриное филе охлаждённое', '12.0', 'кг', '420.00', '5040.00'],
      ['2', 'Картофель мытый', '25.0', 'кг', '64.00', '1600.00'],
      ['3', 'Молоко 3.2%', '18.0', 'л', '94.00', '1692.00'],
      ['4', 'Масло подсолнечное раф.', '6.0', 'л', '158.00', '948.00'],
      ['5', 'Рис длиннозёрный', '10.0', 'кг', '135.00', '1350.00'],
      ['6', 'Сыр Российский 45%', '4.5', 'кг', '780.00', '3510.00'],
    ];

    ctx.font = '18px sans-serif';
    rows.forEach((row, i) => {
      const yTop = 216 + i * 54;
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 1;
      ctx.strokeRect(48, yTop, 824, 54);
      ctx.fillStyle = '#0F172A';
      const yText = yTop + 34;
      ctx.fillText(row[0], 64, yText);
      ctx.fillText(row[1], 105, yText);
      ctx.fillText(row[2], 485, yText);
      ctx.fillText(row[3], 578, yText);
      ctx.fillText(row[4], 648, yText);
      ctx.fillText(row[5], 758, yText);
    });

    ctx.font = 'bold 22px sans-serif';
    ctx.fillStyle = '#0F172A';
    ctx.fillText('Итого к оплате: 14 140,00 руб.', 510, 610);

    ctx.font = '16px sans-serif';
    ctx.fillStyle = '#475569';
    ctx.fillText('Отпустил: Кладовщик Соколов А.В.      Принял: Шеф-повар', 48, 685);

    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Failed to generate sample invoice'));
          return;
        }
        resolve(new File([blob], 'sample-invoice.png', { type: 'image/png' }));
      },
      'image/png',
      0.95
    );
  });
}
