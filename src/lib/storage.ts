import type { AppDatabase, CategoryType, Product, UnitType, WriteOff } from '../types';

const DB_NAME = 'staff_kitchen_db';
const DB_VERSION = 1;
const STORE_NAME = 'state';
const DATA_KEY = 'app_database_v1';
const LS_FALLBACK_KEY = 'staff_kitchen_fallback_v1';

export const UNITS: UnitType[] = ['кг', 'г', 'л', 'мл', 'шт', 'уп'];

export const CATEGORIES: CategoryType[] = [
  'Мясо и птица',
  'Овощи и фрукты',
  'Молочные',
  'Бакалея',
  'Напитки',
  'Специи и соусы',
  'Прочее',
];

function createStarterProducts(): Product[] {
  const now = new Date().toISOString();
  const base: Array<{ name: string; unit: UnitType; category: CategoryType; price: number }> = [
    { name: 'Куриное филе охлаждённое', unit: 'кг', category: 'Мясо и птица', price: 395 },
    { name: 'Фарш говяжий', unit: 'кг', category: 'Мясо и птица', price: 540 },
    { name: 'Картофель мытый', unit: 'кг', category: 'Овощи и фрукты', price: 58 },
    { name: 'Лук репчатый', unit: 'кг', category: 'Овощи и фрукты', price: 46 },
    { name: 'Морковь столовая', unit: 'кг', category: 'Овощи и фрукты', price: 52 },
    { name: 'Крупа гречневая', unit: 'кг', category: 'Бакалея', price: 112 },
    { name: 'Рис длиннозёрный', unit: 'кг', category: 'Бакалея', price: 128 },
    { name: 'Макароны перья', unit: 'кг', category: 'Бакалея', price: 96 },
    { name: 'Масло подсолнечное раф.', unit: 'л', category: 'Бакалея', price: 145 },
    { name: 'Молоко 3.2%', unit: 'л', category: 'Молочные', price: 89 },
    { name: 'Сметана 20%', unit: 'кг', category: 'Молочные', price: 290 },
    { name: 'Яйцо куриное С1', unit: 'шт', category: 'Молочные', price: 12.5 },
    { name: 'Хлеб пшеничный нарезной', unit: 'шт', category: 'Бакалея', price: 54 },
    { name: 'Чай чёрный листовой', unit: 'уп', category: 'Напитки', price: 210 },
  ];

  return base.map((item, idx) => ({
    id: `starter-${idx + 1}`,
    name: item.name,
    unit: item.unit,
    category: item.category,
    price: item.price,
    updatedAt: now,
    priceHistory: [{ price: item.price, date: now, source: 'manual' }],
  }));
}

export function createInitialDatabase(): AppDatabase {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    products: createStarterProducts(),
    writeOffs: [],
    requests: [],
    ocrLogs: [],
  };
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB'));
  });
}

export async function loadDatabase(): Promise<AppDatabase> {
  try {
    const db = await openDatabase();
    const record = await new Promise<AppDatabase | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(DATA_KEY);
      req.onsuccess = () => resolve(req.result as AppDatabase | undefined);
      req.onerror = () => reject(req.error);
    });
    db.close();

    if (record && Array.isArray(record.products) && Array.isArray(record.writeOffs)) {
      return {
        version: record.version ?? 1,
        updatedAt: record.updatedAt,
        products: record.products,
        writeOffs: record.writeOffs,
        requests: Array.isArray(record.requests) ? record.requests : [],
        ocrLogs: Array.isArray(record.ocrLogs) ? record.ocrLogs : [],
      };
    }
  } catch {
    // Fallback to localStorage
  }

  try {
    const raw = localStorage.getItem(LS_FALLBACK_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as AppDatabase;
      if (parsed && Array.isArray(parsed.products)) {
        return {
          version: parsed.version ?? 1,
          updatedAt: parsed.updatedAt,
          products: parsed.products,
          writeOffs: Array.isArray(parsed.writeOffs) ? parsed.writeOffs : [],
          requests: Array.isArray(parsed.requests) ? parsed.requests : [],
          ocrLogs: Array.isArray(parsed.ocrLogs) ? parsed.ocrLogs : [],
        };
      }
    }
  } catch {
    // Ignore parse errors
  }

  const initial = createInitialDatabase();
  await saveDatabase(initial);
  return initial;
}

export async function saveDatabase(data: AppDatabase): Promise<void> {
  try {
    localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(data));
  } catch {
    // Ignore quota errors on fallback mirror
  }

  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(data, DATA_KEY);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
    db.close();
  } catch {
    // Fallback already saved to localStorage
  }
}

export function exportWriteOffsToCsv(writeOffs: WriteOff[]): string {
  const header = ['Дата', 'Время', 'Сотрудников', 'Продукт', 'Категория', 'Кол-во', 'Ед.', 'Цена (₽)', 'Сумма (₽)', 'Что готовили / Комментарий'];
  const rows: string[] = [header.join(';')];

  for (const doc of writeOffs) {
    const d = new Date(doc.createdAt);
    const dateStr = doc.dateKey ? doc.dateKey.split('-').reverse().join('.') : d.toLocaleDateString('ru-RU');
    const timeStr = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    for (const item of doc.items) {
      const cols = [
        dateStr,
        timeStr,
        String(doc.staffCount),
        item.productName,
        item.category,
        String(item.quantity).replace('.', ','),
        item.unit,
        String(item.unitPrice).replace('.', ','),
        String(item.total).replace('.', ','),
        doc.comment ?? '',
      ].map((cell) => `"${cell.replace(/"/g, '""')}"`);
      rows.push(cols.join(';'));
    }
  }

  return '\uFEFF' + rows.join('\r\n');
}
