import type { WorkSheet } from 'xlsx';
import {
  BASE_PER_UNIT,
  inferMeasureType,
  normalizeMeasureType,
  parseDecimal,
  type MeasureType
} from './measure';

/**
 * Planilla única de inventario: define las 24 columnas canónicas que usan
 * la exportación, la plantilla y la importación de productos.
 */
export const PRODUCT_SPREADSHEET_HEADERS = [
  'SKU',
  'Nombre',
  'Código de Barras',
  'Categoría',
  'Marca',
  'Unidad',
  'Tipo de Medida',
  'Factor Base',
  'Moneda',
  'Costo',
  'Precio Venta',
  'Precio al Mayor',
  'Precio Personalizado',
  'IVA (%)',
  'Stock',
  'Stock Base',
  'Stock Mínimo',
  'Stock Mínimo Base',
  'Estado',
  'Destacado',
  'Vencimiento',
  'Sucursal',
  'Sucursal ID',
  'Imagen'
] as const;

export type ProductSpreadsheetHeader = (typeof PRODUCT_SPREADSHEET_HEADERS)[number];

type SpreadsheetField =
  | 'sku'
  | 'name'
  | 'barcode'
  | 'category'
  | 'brand'
  | 'unit'
  | 'measureType'
  | 'basePerUnit'
  | 'currency'
  | 'cost'
  | 'price'
  | 'priceWholesale'
  | 'priceCustom'
  | 'ivaPercent'
  | 'stock'
  | 'stockBase'
  | 'minStock'
  | 'minStockBase'
  | 'status'
  | 'isFeatured'
  | 'expiryDate'
  | 'branch'
  | 'branchId'
  | 'image';

const HEADER_TO_FIELD: Record<ProductSpreadsheetHeader, SpreadsheetField> = {
  SKU: 'sku',
  Nombre: 'name',
  'Código de Barras': 'barcode',
  Categoría: 'category',
  Marca: 'brand',
  Unidad: 'unit',
  'Tipo de Medida': 'measureType',
  'Factor Base': 'basePerUnit',
  Moneda: 'currency',
  Costo: 'cost',
  'Precio Venta': 'price',
  'Precio al Mayor': 'priceWholesale',
  'Precio Personalizado': 'priceCustom',
  'IVA (%)': 'ivaPercent',
  Stock: 'stock',
  'Stock Base': 'stockBase',
  'Stock Mínimo': 'minStock',
  'Stock Mínimo Base': 'minStockBase',
  Estado: 'status',
  Destacado: 'isFeatured',
  Vencimiento: 'expiryDate',
  Sucursal: 'branch',
  'Sucursal ID': 'branchId',
  Imagen: 'image'
};

/** Alias aceptados al importar para mantener compatibilidad con libros anteriores. */
const FIELD_ALIASES: Record<SpreadsheetField, string[]> = {
  sku: ['sku', 'codigo', 'codigo sku', 'clave', 'codigo de producto', 'producto sku', 'sku producto'],
  name: ['nombre', 'producto', 'descripcion', 'nombre del producto', 'nombre producto', 'producto nombre', 'name'],
  barcode: ['codigo de barras', 'codigo de barra', 'codigo barras', 'barcode', 'barras', 'ean', 'codigo ean'],
  category: ['categoria', 'category', 'rubro'],
  brand: ['marca', 'brand', 'fabricante'],
  unit: ['unidad', 'unidad de medida', 'unit', 'unidad venta'],
  measureType: ['tipo de medida', 'tipo medida', 'medida', 'measure type', 'tipo', 'clase de medida'],
  basePerUnit: [
    'factor base',
    'factor',
    'base por unidad',
    'base per unit',
    'factor de conversion',
    'factor conversion'
  ],
  currency: ['moneda', 'currency', 'divisa', 'tipo de moneda'],
  cost: ['costo', 'costo usd', 'costo de compra', 'costo de compra usd', 'cost', 'cost usd', 'costo unitario'],
  price: [
    'precio venta',
    'precio de venta',
    'precio',
    'pvp',
    'precio pvp',
    'precio pvp usd',
    'precio de venta usd',
    'precio venta usd',
    'price',
    'price usd',
    'precio unitario'
  ],
  priceWholesale: [
    'precio al mayor',
    'precio mayor',
    'precio mayorista',
    'precio al mayor usd',
    'precio mayor usd',
    'precio mayorista usd',
    'precio al por mayor',
    'wholesale',
    'wholesale price'
  ],
  priceCustom: [
    'precio personalizado',
    'precio personal',
    'precio personalizado usd',
    'precio personal usd',
    'custom price',
    'precio custom'
  ],
  ivaPercent: ['iva', 'iva %', 'iva porcentaje', 'esquema iva', 'iva percent', 'tax', 'impuesto', 'alicuota iva'],
  stock: ['stock', 'stock actual', 'existencia', 'existencias', 'cantidad', 'cantidad stock', 'stock disponible'],
  stockBase: ['stock base', 'stock en base', 'existencia base', 'stock base entero'],
  minStock: ['stock minimo', 'minimo', 'min stock', 'stock minimo unidad', 'stock minimo mayor'],
  minStockBase: ['stock minimo base', 'min stock base', 'minimo base'],
  status: ['estado', 'status', 'situacion'],
  isFeatured: ['destacado', 'destacar', 'is featured', 'featured', 'producto destacado'],
  expiryDate: [
    'vencimiento',
    'fecha vencimiento',
    'fecha de vencimiento',
    'expiry',
    'expiry date',
    'fecha expiracion',
    'fecha de expiracion'
  ],
  branch: [
    'sucursal',
    'sede',
    'sede o almacen',
    'almacen',
    'branch',
    'branch name',
    'nombre sucursal',
    'sucursal nombre',
    'tienda',
    // Columna legada: Ubicación no es un campo real del producto; se acepta como alias de Sucursal.
    'ubicacion',
    'ubicacion actual',
    'location'
  ],
  branchId: ['sucursal id', 'id sucursal', 'id de sucursal', 'branch id', 'branchid'],
  image: ['imagen', 'image', 'image url', 'url imagen', 'url de imagen', 'foto', 'imagen url', 'link imagen']
};

interface HeaderMatch {
  field: SpreadsheetField;
  priority: number;
}

const HEADER_LOOKUP = new Map<string, HeaderMatch>();

for (const header of PRODUCT_SPREADSHEET_HEADERS) {
  HEADER_LOOKUP.set(normalizeSpreadsheetHeader(header), {
    field: HEADER_TO_FIELD[header],
    priority: 2
  });
}

for (const [field, aliases] of Object.entries(FIELD_ALIASES) as Array<[SpreadsheetField, string[]]>) {
  for (const alias of aliases) {
    const normalized = normalizeSpreadsheetHeader(alias);
    if (!HEADER_LOOKUP.has(normalized)) {
      HEADER_LOOKUP.set(normalized, { field, priority: 1 });
    }
  }
}

/** Normaliza encabezados: minúsculas, sin tildes ni signos y con espacios simples. */
export function normalizeSpreadsheetHeader(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export interface ProductSpreadsheetSource {
  sku: string;
  name: string;
  barcode?: string | null;
  category?: string | null;
  brand?: string | null;
  unit?: string | null;
  measureType?: string | null;
  basePerUnit?: number | null;
  cost: number;
  price: number;
  priceWholesale?: number | null;
  priceCustom?: number | null;
  ivaPercent?: number | null;
  stock: number;
  stockBase?: number | null;
  minStock: number;
  minStockBase?: number | null;
  status?: string | null;
  isFeatured?: boolean | null;
  expiryDate?: string | null;
  branchName?: string | null;
  branchId?: string | null;
  image?: string | null;
}

export interface ProductImportIssue {
  row: number;
  messages: string[];
}

export interface ProductImportResult {
  products: ParsedProductImport[];
  errors: ProductImportIssue[];
}

export interface ParsedProductImport {
  sku: string;
  name: string;
  barcode: string;
  category: string;
  brand: string;
  unit: string;
  measureType: MeasureType;
  basePerUnit: number;
  costUsd: number;
  priceUsd: number;
  priceWholesaleUsd: number;
  priceCustomUsd: number;
  ivaPercent: number | null;
  stock: number;
  stockBase: number;
  minStock: number;
  minStockBase: number;
  status: string;
  isFeatured: boolean;
  expiryDate: string | null;
  branchId?: string;
  branchName?: string;
  imageUrl: string;
}

export interface ProductBranchOption {
  id?: string;
  code?: string;
  name: string;
  status?: string;
}

export interface ProductImportOptions {
  activeExchangeRate: number;
  /** Compatibilidad con archivos antiguos sin columna Moneda. */
  convertLegacyBsToUsd?: boolean;
  branches?: ProductBranchOption[];
  /** Número de fila de Excel donde inicia la matriz recibida. */
  baseRowNumber?: number;
}

const MEASURE_TYPE_ALIASES: Record<string, MeasureType> = {
  unidad: 'UNIDAD',
  unidades: 'UNIDAD',
  unit: 'UNIDAD',
  und: 'UNIDAD',
  unds: 'UNIDAD',
  uds: 'UNIDAD',
  u: 'UNIDAD',
  pieza: 'UNIDAD',
  piezas: 'UNIDAD',
  peso: 'PESO',
  weight: 'PESO',
  masa: 'PESO',
  kg: 'PESO',
  kilo: 'PESO',
  kilos: 'PESO',
  kilogramo: 'PESO',
  kilogramos: 'PESO',
  g: 'PESO',
  gr: 'PESO',
  gramo: 'PESO',
  gramos: 'PESO',
  volumen: 'VOLUMEN',
  volume: 'VOLUMEN',
  liquido: 'VOLUMEN',
  l: 'VOLUMEN',
  lt: 'VOLUMEN',
  litro: 'VOLUMEN',
  litros: 'VOLUMEN',
  ml: 'VOLUMEN',
  mililitro: 'VOLUMEN',
  mililitros: 'VOLUMEN',
  longitud: 'LONGITUD',
  length: 'LONGITUD',
  largo: 'LONGITUD',
  m: 'LONGITUD',
  mt: 'LONGITUD',
  mts: 'LONGITUD',
  metro: 'LONGITUD',
  metros: 'LONGITUD',
  mm: 'LONGITUD',
  milimetro: 'LONGITUD',
  milimetros: 'LONGITUD'
};

const roundMoney = (value: number): number =>
  Math.round((Number(value) + Number.EPSILON) * 100) / 100;

const roundQuantity = (value: number): number =>
  Math.round((Number(value) + Number.EPSILON) * 1000) / 1000;

export function resolveSpreadsheetMeasure(unit?: string | null, stored?: string | null): MeasureType {
  const fromUnit = inferMeasureType(unit);
  if (fromUnit !== 'UNIDAD') return fromUnit;
  return normalizeMeasureType(stored);
}

/** Devuelve el porcentaje numérico de IVA a partir de una etiqueta o número. */
export function parseIvaOption(value: unknown): { value?: number | null; error?: string } {
  if (value === null || value === undefined) return { value: null };
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      return { error: 'IVA (%) debe ser un número entre 0 y 100.' };
    }
    return { value: roundMoney(value) };
  }
  const raw = String(value).trim();
  const normalized = normalizeSpreadsheetHeader(raw);
  if (!normalized || ['sin definir', 'no definido', 'sin iva definido', 'n a', 'na', 'ninguno'].includes(normalized)) {
    return { value: null };
  }
  if (normalized.includes('exento')) return { value: 0 };
  if (normalized.includes('reducido')) return { value: 8 };
  if (normalized.includes('general')) return { value: 16 };

  const parsed = parseNumericCell(raw);
  if (parsed === null) return { error: `IVA (%) no es un valor válido: «${raw}».` };
  if (parsed === undefined) return { value: null };
  if (parsed < 0 || parsed > 100) {
    return { error: 'IVA (%) debe ser un número entre 0 y 100.' };
  }
  return { value: roundMoney(parsed) };
}

export function formatIvaLabel(percent: number | null | undefined): string {
  if (percent === null || percent === undefined) return 'Sin definir';
  if (percent === 16) return 'General (16%)';
  if (percent === 8) return 'Reducido (8%)';
  if (percent === 0) return 'Exento (0%)';
  return `${percent}%`;
}

export function buildProductExportRow(source: ProductSpreadsheetSource): Record<ProductSpreadsheetHeader, string | number> {
  const measureType = resolveSpreadsheetMeasure(source.unit, source.measureType);
  const basePerUnit =
    source.basePerUnit !== null && source.basePerUnit !== undefined && Number(source.basePerUnit) > 0
      ? Number(source.basePerUnit)
      : BASE_PER_UNIT[measureType];
  const stock = Number(source.stock) || 0;
  const minStock = Number(source.minStock) || 0;
  const stockBase =
    source.stockBase !== null && source.stockBase !== undefined
      ? Math.round(Number(source.stockBase) || 0)
      : Math.round(stock * basePerUnit);
  const minStockBase =
    source.minStockBase !== null && source.minStockBase !== undefined
      ? Math.round(Number(source.minStockBase) || 0)
      : Math.round(minStock * basePerUnit);

  return {
    SKU: source.sku || '',
    Nombre: source.name || '',
    'Código de Barras': source.barcode || '',
    Categoría: source.category || 'General',
    Marca: source.brand || 'Genérica',
    Unidad: source.unit || 'Unidad',
    'Tipo de Medida': measureType,
    'Factor Base': basePerUnit,
    Moneda: 'USD',
    Costo: Number(source.cost) || 0,
    'Precio Venta': Number(source.price) || 0,
    'Precio al Mayor': Number(source.priceWholesale) || 0,
    'Precio Personalizado': Number(source.priceCustom) || 0,
    'IVA (%)':
      source.ivaPercent === null || source.ivaPercent === undefined ? '' : Number(source.ivaPercent),
    Stock: stock,
    'Stock Base': stockBase,
    'Stock Mínimo': minStock,
    'Stock Mínimo Base': minStockBase,
    Estado: source.status || 'Activo',
    Destacado: source.isFeatured ? 'Sí' : 'No',
    Vencimiento: source.expiryDate || '',
    Sucursal: source.branchName || '',
    'Sucursal ID': source.branchId || '',
    Imagen: source.image || ''
  };
}

/** Matriz lista para exportar o para crear la hoja de plantilla (encabezados + filas). */
export function buildProductExportMatrix(
  products: ProductSpreadsheetSource[]
): Array<Array<string | number>> {
  const rows = products.map(buildProductExportRow);
  return [
    [...PRODUCT_SPREADSHEET_HEADERS],
    ...rows.map((row) => PRODUCT_SPREADSHEET_HEADERS.map((header) => row[header] ?? ''))
  ];
}

interface DetectedHeader {
  rowIndex: number;
  columns: Partial<Record<SpreadsheetField, number>>;
  /** Columna legada (por ejemplo Ubicación) usada solo si Sucursal viene vacía. */
  fallbackBranchColumn?: number;
}

/** Busca la fila de encabezados aunque el archivo tenga membrete fiscal arriba. */
export function detectProductHeaderRow(rows: unknown[][]): DetectedHeader | null {
  const limit = Math.min(rows.length, 30);
  for (let rowIndex = 0; rowIndex < limit; rowIndex++) {
    const row = Array.isArray(rows[rowIndex]) ? rows[rowIndex] : [];
    const selected = new Map<SpreadsheetField, { column: number; priority: number }>();
    const branchCandidates: number[] = [];

    row.forEach((cell, column) => {
      const match = HEADER_LOOKUP.get(normalizeSpreadsheetHeader(cell));
      if (!match) return;
      if (match.field === 'branch') branchCandidates.push(column);
      const current = selected.get(match.field);
      if (!current || match.priority > current.priority) {
        selected.set(match.field, { column, priority: match.priority });
      }
    });

    const hasIdentifier = selected.has('name') || selected.has('sku');
    if (hasIdentifier && selected.size >= 2) {
      const columns: Partial<Record<SpreadsheetField, number>> = {};
      selected.forEach(({ column }, field) => {
        columns[field] = column;
      });
      const chosenBranch = columns.branch;
      const fallbackBranchColumn = branchCandidates.find((column) => column !== chosenBranch);
      return {
        rowIndex,
        columns,
        fallbackBranchColumn
      };
    }
  }
  return null;
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  return String(value).replace(/\u00a0/g, ' ').trim();
}

function isBlankRow(row: unknown[]): boolean {
  return row.every((value) => cellText(value) === '');
}

function isEmptyMarker(raw: string): boolean {
  return raw === '' || raw === '—' || raw === '–' || raw === '-';
}

/** Devuelve undefined si está vacío, null si no es número y el número si es válido. */
function parseNumericCell(value: unknown): number | null | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  const raw = String(value).replace(/\u00a0/g, ' ').trim();
  if (isEmptyMarker(raw)) return undefined;

  const cleaned = raw
    .replace(/^US\$\s*/i, '')
    .replace(/^\$\s*/, '')
    .replace(/^Bs\.?\s*/i, '')
    .replace(/^USD\s*/i, '')
    .replace(/\s*USD$/i, '')
    .replace(/\s*VES$/i, '')
    .replace(/\s*Bs\.?$/i, '')
    .replace(/%$/, '')
    .trim();

  if (!/^[+-]?[\d.,\s]+$/.test(cleaned)) return null;
  const negative = cleaned.startsWith('-');
  const parsed = parseDecimal(cleaned);
  if (parsed === null) return null;
  return negative ? -Math.abs(parsed) : parsed;
}

function parseCurrencyCell(value: unknown): 'USD' | 'VES' | null {
  const raw = cellText(value);
  if (isEmptyMarker(raw)) return null;
  const rawLower = raw.toLowerCase();
  if (raw.trim() === '$' || rawLower.includes('usd') || rawLower.includes('dolar') || rawLower.includes('dólar') || rawLower.includes('dollar')) {
    return 'USD';
  }
  if (
    rawLower.includes('ves') ||
    rawLower.includes('bolivar') ||
    rawLower.includes('bolívar') ||
    rawLower === 'bs' ||
    rawLower === 'bs.'
  ) {
    return 'VES';
  }
  return null;
}

function parseMeasureTypeCell(value: string): MeasureType | null {
  const normalized = normalizeSpreadsheetHeader(value).replace(/\s+/g, '');
  return MEASURE_TYPE_ALIASES[normalized] ?? null;
}

function parseFeaturedCell(value: unknown): { value?: boolean; error?: string } {
  if (value === null || value === undefined) return { value: false };
  if (typeof value === 'boolean') return { value };
  if (typeof value === 'number') {
    if (value === 1) return { value: true };
    if (value === 0) return { value: false };
    return { error: 'Destacado debe ser Sí o No.' };
  }
  const raw = cellText(value);
  const normalized = normalizeSpreadsheetHeader(raw);
  if (isEmptyMarker(raw) || ['no', 'false', 'falso', '0', 'n'].includes(normalized)) return { value: false };
  if (['si', 'true', 'verdadero', '1', 's', 'x', 'yes', 'destacado'].includes(normalized)) return { value: true };
  return { error: `Destacado no es un valor válido: «${raw}». Usa Sí o No.` };
}

function formatIsoDate(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseExpiryCell(value: unknown): { value?: string | null; error?: string } {
  if (value === null || value === undefined) return { value: null };
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return { error: 'Vencimiento no es una fecha válida.' };
    const iso = formatIsoDate(value.getFullYear(), value.getMonth() + 1, value.getDate());
    return iso ? { value: iso } : { error: 'Vencimiento no es una fecha válida.' };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { error: 'Vencimiento no es una fecha válida.' };
    // Fecha serial de Excel (sistema 1900): 1 = 1900-01-01.
    const wholeDays = Math.floor(value);
    const epoch = wholeDays >= 60 ? Date.UTC(1899, 11, 30) : Date.UTC(1899, 11, 31);
    const parsedDate = new Date(epoch + wholeDays * 86400000);
    if (Number.isNaN(parsedDate.getTime())) {
      return { error: 'Vencimiento no es una fecha válida.' };
    }
    const iso = formatIsoDate(
      parsedDate.getUTCFullYear(),
      parsedDate.getUTCMonth() + 1,
      parsedDate.getUTCDate()
    );
    return iso ? { value: iso } : { error: 'Vencimiento no es una fecha válida.' };
  }
  const raw = cellText(value);
  if (isEmptyMarker(raw) || ['sin fecha', 'sin vencimiento', 'n a', 'na'].includes(normalizeSpreadsheetHeader(raw))) {
    return { value: null };
  }

  const isoMatch = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/);
  if (isoMatch) {
    const iso = formatIsoDate(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
    return iso ? { value: iso } : { error: `Vencimiento no es una fecha válida: «${raw}».` };
  }

  const localMatch = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (localMatch) {
    const iso = formatIsoDate(Number(localMatch[3]), Number(localMatch[2]), Number(localMatch[1]));
    return iso ? { value: iso } : { error: `Vencimiento no es una fecha válida: «${raw}».` };
  }

  return { error: `Vencimiento no es una fecha válida: «${raw}». Usa AAAA-MM-DD o DD/MM/AAAA.` };
}

interface ResolvedBranch {
  id?: string;
  name?: string;
}

function resolveBranchRow(
  branchIdRaw: string,
  branchRaw: string,
  branches: ProductBranchOption[]
): { branch?: ResolvedBranch; error?: string } {
  const branchIdText = isEmptyMarker(branchIdRaw) ? '' : branchIdRaw;
  const branchText = isEmptyMarker(branchRaw) ? '' : branchRaw;
  if (!branchIdText && !branchText) return { branch: {} };

  let byId: ProductBranchOption | undefined;
  if (branchIdText) {
    const idNorm = normalizeSpreadsheetHeader(branchIdText);
    byId = branches.find((branch) => branch.id && normalizeSpreadsheetHeader(branch.id) === idNorm);
    if (!byId) {
      return { error: `La sucursal con ID «${branchIdText}» no existe en la organización activa.` };
    }
  }

  let byReference: ProductBranchOption | undefined;
  if (branchText) {
    const refNorm = normalizeSpreadsheetHeader(branchText);
    const matches = branches.filter((branch) =>
      [branch.id, branch.code, branch.name].some(
        (candidate) => candidate && normalizeSpreadsheetHeader(candidate) === refNorm
      )
    );
    const unique = matches.filter(
      (branch, index) =>
        matches.findIndex((candidate) =>
          branch.id && candidate.id
            ? normalizeSpreadsheetHeader(candidate.id) === normalizeSpreadsheetHeader(branch.id)
            : candidate === branch
        ) === index
    );
    if (unique.length === 0) {
      return { error: `La sucursal «${branchText}» no existe en la organización activa.` };
    }
    if (unique.length > 1) {
      return {
        error: `La sucursal «${branchText}» coincide con varias sedes. Usa la columna Sucursal ID.`
      };
    }
    byReference = unique[0];
  }

  if (byId && byReference) {
    const same =
      byId.id && byReference.id
        ? normalizeSpreadsheetHeader(byId.id) === normalizeSpreadsheetHeader(byReference.id)
        : byId === byReference;
    if (!same) {
      return { error: 'Sucursal y Sucursal ID apuntan a sedes distintas.' };
    }
  }

  const chosen = byId || byReference;
  return { branch: chosen ? { id: chosen.id, name: chosen.name } : {} };
}

interface ResolvedQuantity {
  major: number;
  base: number;
}

function resolveQuantityPair(
  measureType: MeasureType,
  basePerUnit: number,
  majorInput: number | undefined,
  baseInput: number | undefined,
  labelMajor: string,
  labelBase: string,
  rowErrors: string[]
): ResolvedQuantity {
  const hasBase = baseInput !== undefined;
  const hasMajor = majorInput !== undefined;

  if (hasBase) {
    if (!Number.isInteger(baseInput)) {
      rowErrors.push(`${labelBase} debe ser un número entero (unidad mínima).`);
    }
  }

  if (hasBase && hasMajor) {
    const major = measureType === 'UNIDAD' ? Math.round(majorInput) : roundQuantity(majorInput);
    const base = Math.round(baseInput);
    const expected = Math.round(major * basePerUnit);
    if (Math.abs(expected - base) > 1) {
      rowErrors.push(
        `${labelMajor} y ${labelBase} no coinciden: ${labelMajor}=${major} × Factor Base ${basePerUnit} = ${expected}, pero ${labelBase}=${base}.`
      );
    }
    return { major, base };
  }

  if (hasBase) {
    const base = Math.round(baseInput);
    const majorRaw = base / basePerUnit;
    const major = measureType === 'UNIDAD' ? Math.round(majorRaw) : roundQuantity(majorRaw);
    return { major, base };
  }

  if (hasMajor) {
    const major = measureType === 'UNIDAD' ? Math.round(majorInput) : roundQuantity(majorInput);
    const base = Math.round(major * basePerUnit);
    return { major, base };
  }

  return { major: 0, base: 0 };
}

/** Lee la fila de encabezados y las filas de productos de una matriz de celdas. */
export function parseProductSpreadsheetRows(
  rows: unknown[][],
  options: ProductImportOptions
): ProductImportResult {
  const errors: ProductImportIssue[] = [];
  const products: ParsedProductImport[] = [];
  const baseRowNumber = options.baseRowNumber ?? 1;
  const branches = options.branches || [];

  const header = detectProductHeaderRow(rows);
  if (!header) {
    errors.push({
      row: baseRowNumber,
      messages: [
        'No se encontró la fila de encabezados. Debe incluir al menos las columnas Nombre y otra columna del formato de inventario.'
      ]
    });
    return { products, errors };
  }

  const headerRowNumber = baseRowNumber + header.rowIndex;
  if (header.columns.name === undefined) {
    errors.push({
      row: headerRowNumber,
      messages: ['Falta la columna obligatoria «Nombre» en los encabezados del archivo.']
    });
    return { products, errors };
  }

  for (let rowIndex = header.rowIndex + 1; rowIndex < rows.length; rowIndex++) {
    const row = Array.isArray(rows[rowIndex]) ? rows[rowIndex] : [];
    if (isBlankRow(row)) continue;

    const rowNumber = baseRowNumber + rowIndex;
    const rowErrors: string[] = [];
    const cell = (field: SpreadsheetField): unknown => {
      const column = header.columns[field];
      return column === undefined ? undefined : row[column];
    };
    const text = (field: SpreadsheetField): string => {
      const value = cell(field);
      if (value instanceof Date) return value.toISOString().slice(0, 10);
      return cellText(value);
    };

    const sku = text('sku');
    const name = text('name');
    if (!name) rowErrors.push('El nombre del producto es obligatorio.');

    const barcode = text('barcode');
    const category = text('category') || 'General';
    const brand = text('brand') || 'Genérica';
    const unit = text('unit') || 'Unidad';

    const measureRaw = text('measureType');
    let measureType: MeasureType;
    if (measureRaw) {
      const parsedMeasure = parseMeasureTypeCell(measureRaw);
      if (!parsedMeasure) {
        rowErrors.push(
          `Tipo de Medida no reconocido: «${measureRaw}». Usa UNIDAD, PESO, VOLUMEN o LONGITUD.`
        );
        measureType = inferMeasureType(unit);
      } else {
        measureType = parsedMeasure;
      }
    } else {
      measureType = inferMeasureType(unit);
    }

    const factorRaw = parseNumericCell(cell('basePerUnit'));
    let basePerUnit = BASE_PER_UNIT[measureType];
    if (factorRaw === null) {
      rowErrors.push('Factor Base no es un número válido.');
    } else if (factorRaw !== undefined) {
      if (!Number.isInteger(factorRaw) || factorRaw <= 0) {
        rowErrors.push('Factor Base debe ser un entero positivo.');
      } else {
        basePerUnit = factorRaw;
      }
    }

    const readNumber = (field: SpreadsheetField, label: string): number | undefined => {
      const parsed = parseNumericCell(cell(field));
      if (parsed === null) {
        rowErrors.push(`${label} no es un número válido.`);
        return undefined;
      }
      if (parsed !== undefined && parsed < 0) {
        rowErrors.push(`${label} no puede ser negativo.`);
        return undefined;
      }
      return parsed;
    };

    const rawCost = readNumber('cost', 'Costo');
    const rawPrice = readNumber('price', 'Precio Venta');
    const rawWholesale = readNumber('priceWholesale', 'Precio al Mayor');
    const rawCustom = readNumber('priceCustom', 'Precio Personalizado');

    const currencyRaw = text('currency');
    let currency: 'USD' | 'VES' | '' = '';
    if (!isEmptyMarker(currencyRaw)) {
      const parsedCurrency = parseCurrencyCell(currencyRaw);
      if (!parsedCurrency) {
        rowErrors.push(`Moneda no reconocida: «${currencyRaw}». Usa USD o VES.`);
      } else {
        currency = parsedCurrency;
      }
    }
    const shouldConvert = currency === 'VES' || (currency === '' && Boolean(options.convertLegacyBsToUsd));
    const rate = Number(options.activeExchangeRate);
    const canConvert = Number.isFinite(rate) && rate > 0;
    if (shouldConvert && !canConvert) {
      rowErrors.push(
        'No hay una tasa de cambio activa para convertir los importes en bolívares a dólares.'
      );
    }
    const normalizeMoney = (value: number | undefined): number => {
      const amount = value ?? 0;
      if (shouldConvert && canConvert) return roundMoney(amount / rate);
      return roundMoney(amount);
    };

    const costUsd = normalizeMoney(rawCost);
    const priceUsd = normalizeMoney(rawPrice);
    const priceWholesaleUsd = normalizeMoney(rawWholesale);
    const priceCustomUsd = normalizeMoney(rawCustom);

    const ivaParsed = parseIvaOption(cell('ivaPercent'));
    if (ivaParsed.error) rowErrors.push(ivaParsed.error);
    const ivaPercent = ivaParsed.value ?? null;

    const rawStock = readNumber('stock', 'Stock');
    const rawStockBase = readNumber('stockBase', 'Stock Base');
    const rawMinStock = readNumber('minStock', 'Stock Mínimo');
    const rawMinStockBase = readNumber('minStockBase', 'Stock Mínimo Base');

    const stockPair = resolveQuantityPair(
      measureType,
      basePerUnit,
      rawStock,
      rawStockBase,
      'Stock',
      'Stock Base',
      rowErrors
    );
    const minStockPair = resolveQuantityPair(
      measureType,
      basePerUnit,
      rawMinStock,
      rawMinStockBase,
      'Stock Mínimo',
      'Stock Mínimo Base',
      rowErrors
    );

    const status = text('status') || 'Activo';

    const featuredParsed = parseFeaturedCell(cell('isFeatured'));
    if (featuredParsed.error) rowErrors.push(featuredParsed.error);
    const isFeatured = featuredParsed.value ?? false;

    const expiryParsed = parseExpiryCell(cell('expiryDate'));
    if (expiryParsed.error) rowErrors.push(expiryParsed.error);
    const expiryDate = expiryParsed.value ?? null;

    let branchRaw = text('branch');
    if (isEmptyMarker(branchRaw) && header.fallbackBranchColumn !== undefined) {
      branchRaw = cellText(row[header.fallbackBranchColumn]);
    }
    const branchParsed = resolveBranchRow(text('branchId'), branchRaw, branches);
    if (branchParsed.error) rowErrors.push(branchParsed.error);

    const imageUrl = text('image');

    if (rowErrors.length > 0) {
      errors.push({ row: rowNumber, messages: rowErrors });
      continue;
    }

    products.push({
      sku,
      name,
      barcode,
      category,
      brand,
      unit,
      measureType,
      basePerUnit,
      costUsd,
      priceUsd,
      priceWholesaleUsd,
      priceCustomUsd,
      ivaPercent,
      stock: stockPair.major,
      stockBase: stockPair.base,
      minStock: minStockPair.major,
      minStockBase: minStockPair.base,
      status,
      isFeatured,
      expiryDate,
      branchId: branchParsed.branch?.id || undefined,
      branchName: branchParsed.branch?.name || undefined,
      imageUrl
    });
  }

  if (products.length === 0 && errors.length === 0) {
    errors.push({
      row: headerRowNumber + 1,
      messages: ['El archivo no contiene filas de productos para importar.']
    });
  }

  return { products, errors };
}

/** Convierte el índice de columna (0 = A) a su letra en notación A1. */
function columnIndexToLetters(index: number): string {
  let letters = '';
  let n = index;
  while (n >= 0) {
    letters = String.fromCharCode(65 + (n % 26)) + letters;
    n = Math.floor(n / 26) - 1;
  }
  return letters;
}

/** Decodifica una referencia A1 o rango A1:C5 sin depender de SheetJS. */
function decodeWorksheetRange(ref: string): {
  s: { r: number; c: number };
  e: { r: number; c: number };
} {
  const parseCell = (address: string) => {
    const match = address.trim().match(/^\$?([A-Z]+)\$?(\d+)$/i);
    if (!match) return { r: 0, c: 0 };
    const letters = match[1].toUpperCase();
    let col = 0;
    for (let i = 0; i < letters.length; i++) {
      col = col * 26 + (letters.charCodeAt(i) - 64);
    }
    return { r: Math.max(0, Number(match[2]) - 1), c: Math.max(0, col - 1) };
  };
  const [startRef, endRef] = ref.split(':');
  const start = parseCell(startRef || 'A1');
  const end = parseCell(endRef || startRef || 'A1');
  return {
    s: { r: Math.min(start.r, end.r), c: Math.min(start.c, end.c) },
    e: { r: Math.max(start.r, end.r), c: Math.max(start.c, end.c) }
  };
}

/** Lee las celdas de una hoja ya abierta como matriz de valores crudos. */
function worksheetToRows(worksheet: WorkSheet): unknown[][] {
  const ref = worksheet['!ref'];
  if (!ref) return [];
  const range = decodeWorksheetRange(ref);
  const rows: unknown[][] = [];
  for (let r = range.s.r; r <= range.e.r; r++) {
    const row: unknown[] = [];
    for (let c = range.s.c; c <= range.e.c; c++) {
      const address = `${columnIndexToLetters(c)}${r + 1}`;
      const cell = (worksheet as Record<string, { v?: unknown } | undefined>)[address];
      row.push(cell && cell.v !== undefined ? cell.v : '');
    }
    rows.push(row);
  }
  return rows;
}

/** Lee la primera hoja de un libro ya abierto y devuelve filas validadas o errores por fila. */
export function readProductImportWorksheet(
  worksheet: WorkSheet,
  options: ProductImportOptions
): ProductImportResult {
  if (!worksheet || !worksheet['!ref']) {
    return {
      products: [],
      errors: [{ row: 1, messages: ['La hoja del archivo está vacía.'] }]
    };
  }
  const range = decodeWorksheetRange(worksheet['!ref']);
  const rows = worksheetToRows(worksheet);
  return parseProductSpreadsheetRows(rows, {
    ...options,
    baseRowNumber: (options.baseRowNumber ?? 1) + range.s.r
  });
}

export interface ProductSpreadsheetGuideRow {
  Campo: string;
  Tipo: string;
  Obligatorio: string;
  Ejemplo: string;
}

/** Guía completa de la plantilla: una fila por cada columna canónica. */
export const PRODUCT_SPREADSHEET_GUIDE: ProductSpreadsheetGuideRow[] = [
  { Campo: 'SKU', Tipo: 'Texto único', Obligatorio: 'Opcional; si se deja vacío se autogenera', Ejemplo: 'PRD-0001' },
  { Campo: 'Nombre', Tipo: 'Texto', Obligatorio: 'Sí', Ejemplo: 'Aceite de motor 1 L' },
  { Campo: 'Código de Barras', Tipo: 'Texto', Obligatorio: 'Opcional', Ejemplo: '7591234567890' },
  { Campo: 'Categoría', Tipo: 'Texto', Obligatorio: 'Opcional (General)', Ejemplo: 'Lubricantes' },
  { Campo: 'Marca', Tipo: 'Texto', Obligatorio: 'Opcional (Genérica)', Ejemplo: 'Monroe' },
  { Campo: 'Unidad', Tipo: 'Texto', Obligatorio: 'Opcional (Unidad)', Ejemplo: 'Kilogramo, Litro, Metro o Unidad' },
  { Campo: 'Tipo de Medida', Tipo: 'UNIDAD, PESO, VOLUMEN o LONGITUD', Obligatorio: 'Opcional; se deduce de Unidad', Ejemplo: 'PESO' },
  { Campo: 'Factor Base', Tipo: 'Entero positivo', Obligatorio: 'Opcional (1000 en peso/volumen/longitud, 1 en unidad)', Ejemplo: '1000' },
  { Campo: 'Moneda', Tipo: 'USD o VES', Obligatorio: 'Opcional (USD)', Ejemplo: 'USD' },
  { Campo: 'Costo', Tipo: 'Numérico (2 decimales)', Obligatorio: 'Sí', Ejemplo: '10.50' },
  { Campo: 'Precio Venta', Tipo: 'Numérico (2 decimales)', Obligatorio: 'Sí', Ejemplo: '15.00' },
  { Campo: 'Precio al Mayor', Tipo: 'Numérico (2 decimales)', Obligatorio: 'Opcional', Ejemplo: '13.00' },
  { Campo: 'Precio Personalizado', Tipo: 'Numérico (2 decimales)', Obligatorio: 'Opcional', Ejemplo: '12.50' },
  { Campo: 'IVA (%)', Tipo: '16, 8, 0 o vacío (Sin definir)', Obligatorio: 'Opcional', Ejemplo: '16' },
  { Campo: 'Stock', Tipo: 'Numérico ≥ 0', Obligatorio: 'Opcional (admite decimales en peso, volumen y longitud)', Ejemplo: '1.25' },
  { Campo: 'Stock Base', Tipo: 'Entero ≥ 0 en unidad mínima (g, ml, mm o unidades)', Obligatorio: 'Opcional; se calcula con Stock × Factor Base', Ejemplo: '1250' },
  { Campo: 'Stock Mínimo', Tipo: 'Numérico ≥ 0', Obligatorio: 'Opcional', Ejemplo: '0.50' },
  { Campo: 'Stock Mínimo Base', Tipo: 'Entero ≥ 0 en unidad mínima', Obligatorio: 'Opcional; se calcula con Stock Mínimo × Factor Base', Ejemplo: '500' },
  { Campo: 'Estado', Tipo: 'Activo o Inactivo', Obligatorio: 'Opcional (Activo)', Ejemplo: 'Activo' },
  { Campo: 'Destacado', Tipo: 'Sí o No', Obligatorio: 'Opcional (No)', Ejemplo: 'No' },
  { Campo: 'Vencimiento', Tipo: 'Fecha AAAA-MM-DD o DD/MM/AAAA', Obligatorio: 'Opcional', Ejemplo: '2027-12-31' },
  { Campo: 'Sucursal', Tipo: 'Nombre o código de la sede', Obligatorio: 'Opcional', Ejemplo: 'Sede Principal o 001' },
  { Campo: 'Sucursal ID', Tipo: 'UUID de la sede', Obligatorio: 'Opcional', Ejemplo: '00000000-0000-0000-0000-000000000000' },
  { Campo: 'Imagen', Tipo: 'URL de la imagen', Obligatorio: 'Opcional', Ejemplo: 'https://ejemplo.com/producto.webp' }
];
