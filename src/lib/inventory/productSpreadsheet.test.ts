import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { createWorksheetWithBusinessHeader } from '../reportUtils';
import {
  PRODUCT_SPREADSHEET_GUIDE,
  PRODUCT_SPREADSHEET_HEADERS,
  buildProductExportMatrix,
  buildProductExportRow,
  parseIvaOption,
  parseProductSpreadsheetRows,
  readProductImportWorksheet,
  type ProductBranchOption,
  type ProductSpreadsheetSource
} from './productSpreadsheet';

const branchId = '11111111-1111-4111-8111-111111111111';
const branches: ProductBranchOption[] = [
  { id: branchId, code: '001', name: 'Sede Principal' },
  { id: '22222222-2222-4222-8222-222222222222', code: '002', name: 'Almacén Norte' }
];

const baseProduct: ProductSpreadsheetSource = {
  sku: 'ACE-0001',
  name: 'Aceite de motor 1 L',
  barcode: '7591234567890',
  category: 'Lubricantes',
  brand: 'Monroe',
  unit: 'Kilogramo',
  measureType: 'PESO',
  basePerUnit: 1000,
  cost: 10.5,
  price: 15,
  priceWholesale: 13.25,
  priceCustom: 12.75,
  ivaPercent: 8,
  stock: 1.25,
  stockBase: 1250,
  minStock: 0.5,
  minStockBase: 500,
  status: 'Activo',
  isFeatured: true,
  expiryDate: '2027-05-20',
  branchName: 'Sede Principal',
  branchId,
  image: 'https://cdn.ejemplo.com/producto.webp'
};

const toSheet = (rows: unknown[][]): XLSX.WorkSheet => XLSX.utils.aoa_to_sheet(rows);

describe('planilla única de inventario', () => {
  it('exporta las 24 columnas canónicas y conserva todos los campos del producto', () => {
    const row = buildProductExportRow(baseProduct);
    expect(Object.keys(row)).toEqual([...PRODUCT_SPREADSHEET_HEADERS]);
    expect(row['Tipo de Medida']).toBe('PESO');
    expect(row['Factor Base']).toBe(1000);
    expect(row['Moneda']).toBe('USD');
    expect(row['IVA (%)']).toBe(8);
    expect(row['Stock']).toBe(1.25);
    expect(row['Stock Base']).toBe(1250);
    expect(row['Stock Mínimo']).toBe(0.5);
    expect(row['Stock Mínimo Base']).toBe(500);
    expect(row['Destacado']).toBe('Sí');
    expect(row['Vencimiento']).toBe('2027-05-20');
    expect(row['Sucursal']).toBe('Sede Principal');
    expect(row['Sucursal ID']).toBe(branchId);
  });

  it('permite exportar e importar el mismo archivo sin perder datos (incluye membrete fiscal)', async () => {
    const zeroProduct: ProductSpreadsheetSource = {
      ...baseProduct,
      sku: 'ZERO-0001',
      name: 'Producto sin IVA definido',
      ivaPercent: null,
      isFeatured: false,
      expiryDate: null,
      stock: 0,
      stockBase: 0,
      minStock: 0,
      minStockBase: 0,
      priceWholesale: 0,
      priceCustom: 0,
      image: null
    };
    const matrix = buildProductExportMatrix([baseProduct, zeroProduct]);
    const worksheet = await createWorksheetWithBusinessHeader('Catálogo Maestro de Inventario', matrix, {
      isAOA: true
    });

    const result = readProductImportWorksheet(worksheet, {
      activeExchangeRate: 40,
      branches
    });

    expect(result.errors).toEqual([]);
    expect(result.products).toHaveLength(2);
    expect(result.products[0]).toMatchObject({
      sku: 'ACE-0001',
      name: 'Aceite de motor 1 L',
      barcode: '7591234567890',
      category: 'Lubricantes',
      brand: 'Monroe',
      unit: 'Kilogramo',
      measureType: 'PESO',
      basePerUnit: 1000,
      costUsd: 10.5,
      priceUsd: 15,
      priceWholesaleUsd: 13.25,
      priceCustomUsd: 12.75,
      ivaPercent: 8,
      stock: 1.25,
      stockBase: 1250,
      minStock: 0.5,
      minStockBase: 500,
      status: 'Activo',
      isFeatured: true,
      expiryDate: '2027-05-20',
      branchId,
      branchName: 'Sede Principal',
      imageUrl: 'https://cdn.ejemplo.com/producto.webp'
    });
    expect(result.products[1]).toMatchObject({
      sku: 'ZERO-0001',
      ivaPercent: null,
      isFeatured: false,
      expiryDate: null,
      stock: 0,
      stockBase: 0,
      minStock: 0,
      minStockBase: 0,
      priceWholesaleUsd: 0,
      priceCustomUsd: 0,
      imageUrl: ''
    });
  });

  it('detecta encabezados con miembro superior y acepta alias legados', () => {
    const rows = [
      ['Mi negocio', 'RIF: J-1', 'Teléfono: 000'],
      [],
      ['SKU', 'Producto', 'Código de barras', 'Categoría', 'Marca', 'Unidad', 'Moneda', 'Costo (USD)', 'Precio PVP (USD)', 'Stock Actual', 'Stock Mínimo', 'Estado', 'Ubicación', 'Sucursal', 'Imagen', 'Vencimiento', 'Precio al Mayor (USD)', 'Precio Personalizado', 'Destacado', 'IVA (%)'],
      ['LEG-1', 'Producto legado', '123', 'General', 'Genérica', 'Unidad', 'USD', '10', '20', '0', '0', 'Activo', 'Ubicación vieja', 'Sede Principal', '', '2027-01-02', '18', '17', 'Sí', 'General (16%)']
    ];
    const result = parseProductSpreadsheetRows(rows, { activeExchangeRate: 40, branches });
    expect(result.errors).toEqual([]);
    expect(result.products).toHaveLength(1);
    expect(result.products[0]).toMatchObject({
      sku: 'LEG-1',
      name: 'Producto legado',
      barcode: '123',
      costUsd: 10,
      priceUsd: 20,
      priceWholesaleUsd: 18,
      priceCustomUsd: 17,
      stock: 0,
      minStock: 0,
      ivaPercent: 16,
      isFeatured: true,
      expiryDate: '2027-01-02',
      branchId
    });
  });

  it('acepta la plantilla anterior y usa Ubicación solo como alias cuando no hay Sucursal', () => {
    const rows = [
      ['SKU', 'Nombre', 'Barras', 'Categoría', 'Marca', 'Unidad', 'Moneda', 'Costo', 'PVP', 'IVA', 'Stock', 'Stock_Minimo', 'Estado', 'Ubicacion', 'Sucursal', 'Imagen', 'Vencimiento'],
      ['T-1', 'Producto plantilla', '999', 'General', 'Genérica', 'Unidad', 'Dólar (USD)', '2,50', '4,75', 'Exento (0%)', '3', '0', 'Activo', 'Sede Principal', '', '', ''],
      ['T-2', 'Solo ubicación', '', 'General', 'Genérica', 'Litro', 'USD', '10', '20', 'Sin definir', '1.125', '0.25', 'Activo', 'Almacén Norte', '', '', '']
    ];
    const result = parseProductSpreadsheetRows(rows, { activeExchangeRate: 40, branches });
    expect(result.errors).toEqual([]);
    expect(result.products[0]).toMatchObject({
      costUsd: 2.5,
      priceUsd: 4.75,
      ivaPercent: 0,
      stock: 3,
      minStock: 0,
      branchId
    });
    expect(result.products[1]).toMatchObject({
      unit: 'Litro',
      measureType: 'VOLUMEN',
      basePerUnit: 1000,
      stock: 1.125,
      stockBase: 1125,
      minStock: 0.25,
      minStockBase: 250,
      ivaPercent: null,
      branchName: 'Almacén Norte'
    });
  });

  it('conserva el mínimo en cero y lee cantidades decimales sin truncarlas', () => {
    const rows = [
      ['Nombre', 'Unidad', 'Stock', 'Stock_Minimo', 'Stock Base', 'Stock Mínimo Base'],
      ['Decimal', 'Kilogramo', '1.25', '0', '', ''],
      ['Desde base', 'Litro', '', '', '750', '0']
    ];
    const result = parseProductSpreadsheetRows(rows, { activeExchangeRate: 40, branches });
    expect(result.errors).toEqual([]);
    expect(result.products[0]).toMatchObject({
      stock: 1.25,
      stockBase: 1250,
      minStock: 0,
      minStockBase: 0
    });
    expect(result.products[1]).toMatchObject({
      measureType: 'VOLUMEN',
      stock: 0.75,
      stockBase: 750,
      minStock: 0,
      minStockBase: 0
    });
  });

  it('convierte solo los importes en VES y respeta la casilla heredada', () => {
    const rows = [
      ['Nombre', 'Moneda', 'Costo', 'Precio Venta', 'Precio al Mayor', 'Precio Personalizado'],
      ['En bolívares', 'Bolívar (VES)', '4000', '8000', '6000', '7000'],
      ['En dólares', 'Dólar (USD)', '4000', '8000', '6000', '7000']
    ];
    const result = parseProductSpreadsheetRows(rows, {
      activeExchangeRate: 40,
      convertLegacyBsToUsd: true,
      branches
    });
    expect(result.errors).toEqual([]);
    expect(result.products[0]).toMatchObject({
      costUsd: 100,
      priceUsd: 200,
      priceWholesaleUsd: 150,
      priceCustomUsd: 175
    });
    expect(result.products[1]).toMatchObject({
      costUsd: 4000,
      priceUsd: 8000,
      priceWholesaleUsd: 6000,
      priceCustomUsd: 7000
    });

    const legacy = parseProductSpreadsheetRows(
      [
        ['Nombre', 'Costo', 'Precio'],
        ['Sin columna moneda', '400', '800']
      ],
      { activeExchangeRate: 40, convertLegacyBsToUsd: true, branches }
    );
    expect(legacy.errors).toEqual([]);
    expect(legacy.products[0]).toMatchObject({ costUsd: 10, priceUsd: 20 });

    const noRate = parseProductSpreadsheetRows(
      [
        ['Nombre', 'Moneda', 'Costo'],
        ['Sin tasa', 'VES', '4000']
      ],
      { activeExchangeRate: 0, branches }
    );
    expect(noRate.products).toHaveLength(0);
    expect(noRate.errors[0].messages.join(' ')).toContain('tasa de cambio activa');
  });

  it('interpreta IVA, destacado y vencimiento en formatos válidos y reporta inválidos', () => {
    const rows = [
      ['Nombre', 'IVA (%)', 'Destacado', 'Vencimiento'],
      ['A', '16', 'Sí', '2027-05-20'],
      ['B', '8', 'No', '20/05/2027'],
      ['C', 'Exento', '1', ''],
      ['D', 'Sin definir', '', '—'],
      ['E', 'valor raro', 'quizás', 'fecha-mala']
    ];
    const result = parseProductSpreadsheetRows(rows, { activeExchangeRate: 40, branches });
    expect(result.products.map((p) => p.ivaPercent)).toEqual([16, 8, 0, null]);
    expect(result.products.map((p) => p.isFeatured)).toEqual([true, false, true, false]);
    expect(result.products.map((p) => p.expiryDate)).toEqual(['2027-05-20', '2027-05-20', null, null]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].row).toBe(6);
    expect(result.errors[0].messages.join(' ')).toContain('IVA (%)');
    expect(result.errors[0].messages.join(' ')).toContain('Destacado');
    expect(result.errors[0].messages.join(' ')).toContain('Vencimiento');
  });

  it('resuelve sucursales por ID, código o nombre y detecta ambigüedades', () => {
    const rows = [
      ['Nombre', 'Sucursal', 'Sucursal ID'],
      ['Por ID', '', branchId],
      ['Por código', '001', ''],
      ['Por nombre', 'almacen norte', ''],
      ['Mezcla válida', 'Sede Principal', branchId],
      ['Desconocida', 'Sede Fantasma', ''],
      ['ID inexistente', '', '99999999-9999-4999-8999-999999999999'],
      ['Mezcla inválida', 'Almacén Norte', branchId]
    ];
    const result = parseProductSpreadsheetRows(rows, { activeExchangeRate: 40, branches });
    expect(result.products.map((p) => p.branchId)).toEqual([
      branchId,
      branchId,
      '22222222-2222-4222-8222-222222222222',
      branchId
    ]);
    expect(result.errors).toHaveLength(3);
    expect(result.errors.map((e) => e.row)).toEqual([6, 7, 8]);
    expect(result.errors[0].messages.join(' ')).toContain('no existe');
    expect(result.errors[1].messages.join(' ')).toContain('no existe');
    expect(result.errors[2].messages.join(' ')).toContain('sedes distintas');

    const ambiguousBranches: ProductBranchOption[] = [
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Sede Centro' },
      { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Sede Centro' }
    ];
    const ambiguous = parseProductSpreadsheetRows(
      [['Nombre', 'Sucursal'], ['Ambiguo', 'Sede Centro']],
      { activeExchangeRate: 40, branches: ambiguousBranches }
    );
    expect(ambiguous.products).toHaveLength(0);
    expect(ambiguous.errors[0].messages.join(' ')).toContain('varias sedes');
  });

  it('valida todas las filas antes de devolver productos y explica cada error', () => {
    const rows = [
      ['Nombre', 'Costo', 'Precio Venta', 'Unidad', 'Tipo de Medida', 'Factor Base', 'Stock', 'Stock Base'],
      ['', '10', '20', 'Unidad', '', '', '1', ''],
      ['Costo inválido', 'abc', '20', 'Unidad', '', '', '1', ''],
      ['Negativo', '10', '-5', 'Unidad', '', '', '-1', ''],
      ['Factor cero', '10', '20', 'Kilogramo', 'PESO', '0', '1', '1000'],
      ['Base no entera', '10', '20', 'Unidad', 'UNIDAD', '1', '1', '1.5'],
      ['Base inconsistente', '10', '20', 'Kilogramo', 'PESO', '1000', '2', '500'],
      ['Medida inválida', '10', '20', 'Unidad', 'GALAXIA', '', '1', ''],
      ['Fila válida', '10', '20', 'Unidad', '', '', '2', '']
    ];
    const result = parseProductSpreadsheetRows(rows, { activeExchangeRate: 40, branches });
    expect(result.products).toHaveLength(1);
    expect(result.products[0].name).toBe('Fila válida');
    expect(result.errors.map((e) => e.row)).toEqual([2, 3, 4, 5, 6, 7, 8]);
    expect(result.errors[0].messages.join(' ')).toContain('nombre del producto es obligatorio');
    expect(result.errors[1].messages.join(' ')).toContain('Costo no es un número válido');
    expect(result.errors[2].messages.join(' ')).toContain('no puede ser negativo');
    expect(result.errors[3].messages.join(' ')).toContain('Factor Base debe ser un entero positivo');
    expect(result.errors[4].messages.join(' ')).toContain('Stock Base debe ser un número entero');
    expect(result.errors[5].messages.join(' ')).toContain('no coinciden');
    expect(result.errors[6].messages.join(' ')).toContain('Tipo de Medida no reconocido');
  });

  it('informa cuando no encuentra encabezados o no hay filas de productos', () => {
    const withoutHeader = parseProductSpreadsheetRows(
      [['Solo texto', 'sin columnas conocidas']],
      { activeExchangeRate: 40, branches }
    );
    expect(withoutHeader.products).toHaveLength(0);
    expect(withoutHeader.errors[0].messages.join(' ')).toContain('No se encontró la fila de encabezados');

    const emptySheet = parseProductSpreadsheetRows(
      [['SKU', 'Nombre'], ['', '']],
      { activeExchangeRate: 40, branches }
    );
    expect(emptySheet.products).toHaveLength(0);
    expect(emptySheet.errors[0].messages.join(' ')).toContain('no contiene filas de productos');
  });

  it('la guía de la plantilla documenta exactamente las 24 columnas canónicas', () => {
    expect(PRODUCT_SPREADSHEET_HEADERS).toHaveLength(24);
    expect(PRODUCT_SPREADSHEET_GUIDE.map((row) => row.Campo)).toEqual([
      ...PRODUCT_SPREADSHEET_HEADERS
    ]);
    expect(PRODUCT_SPREADSHEET_GUIDE.every((row) => row.Tipo && row.Obligatorio)).toBe(true);
  });

  it('acepta etiquetas y números de IVA habituales', () => {
    expect(parseIvaOption('General (16%)')).toEqual({ value: 16 });
    expect(parseIvaOption('Reducido (8%)')).toEqual({ value: 8 });
    expect(parseIvaOption('Exento (0%)')).toEqual({ value: 0 });
    expect(parseIvaOption('Sin definir')).toEqual({ value: null });
    expect(parseIvaOption('')).toEqual({ value: null });
    expect(parseIvaOption(12)).toEqual({ value: 12 });
    expect(parseIvaOption('120').error).toContain('IVA (%)');
  });
});
