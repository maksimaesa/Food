export type UnitType = 'кг' | 'г' | 'л' | 'мл' | 'шт' | 'уп';

export type CategoryType =
  | 'Мясо и птица'
  | 'Овощи и фрукты'
  | 'Молочные'
  | 'Бакалея'
  | 'Напитки'
  | 'Специи и соусы'
  | 'Прочее';

export type TabId = 'writeoff' | 'ocr' | 'catalog' | 'reports';

export interface PriceHistoryEntry {
  price: number;
  date: string;
  source: 'manual' | 'ocr';
  supplier?: string;
}

export interface Product {
  id: string;
  name: string;
  aliases?: string[];
  unit: UnitType;
  category: CategoryType;
  price: number;
  updatedAt: string;
  lastSupplier?: string;
  priceHistory: PriceHistoryEntry[];
}

export interface WriteOffItem {
  productId: string;
  productName: string;
  unit: UnitType;
  category: CategoryType;
  quantity: number;
  unitPrice: number;
  total: number;
}

export interface WriteOff {
  id: string;
  createdAt: string;
  dateKey: string; // YYYY-MM-DD
  staffCount: number;
  comment: string;
  items: WriteOffItem[];
  totalAmount: number;
}

export interface OcrInvoiceLog {
  id: string;
  scannedAt: string;
  supplierName: string;
  invoiceNumber: string;
  invoiceDate: string;
  itemsCount: number;
  updatedCount: number;
  addedCount: number;
}

export type UserRole = 'admin' | 'staff';

export interface User {
  id: string;
  name: string;
  role: UserRole;
}

export interface WriteOffRequest {
  id: string;
  createdAt: string;
  dateKey: string;
  staffCount: number;
  comment: string;
  items: WriteOffItem[];
  totalAmount: number;
  authorId?: string;
  authorName: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewedAt?: string;
  reviewedBy?: string;
}

export interface AppDatabase {
  version: number;
  updatedAt?: string;
  products: Product[];
  writeOffs: WriteOff[];
  requests: WriteOffRequest[];
  ocrLogs: OcrInvoiceLog[];
  users?: User[];
}

export interface OcrExtractedItem {
  name: string;
  quantity: number;
  unit: UnitType;
  unitPrice: number;
  lineTotal: number;
  originalQuantity?: number;
  originalUnit?: UnitType;
  packWeightGrams?: number;
  weightConverted?: boolean;
}

export interface OcrResponsePayload {
  supplierName: string;
  invoiceNumber: string;
  invoiceDate: string;
  note: string;
  items: OcrExtractedItem[];
}

export interface CatalogCategoryUpdate {
  id: string;
  name: string;
  oldCategory: CategoryType;
  newCategory: CategoryType;
}

export interface CatalogMergeGroup {
  keepId: string;
  mergeIds: string[];
  canonicalName: string;
  category: CategoryType;
  reason: string;
}

export interface CatalogCleanupPlan {
  categoryUpdates: CatalogCategoryUpdate[];
  mergeGroups: CatalogMergeGroup[];
}

export interface InvoiceAiMatch {
  rowId: string;
  matchedProductId: string;
  category: CategoryType;
}

