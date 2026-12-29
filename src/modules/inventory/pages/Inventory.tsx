import { useState, useEffect, useRef, useMemo, useDeferredValue } from 'react';
import type { WorkSheet } from 'xlsx';
import {
  Plus,
  Search,
  Download,
  Upload,
  FileSpreadsheet,
  X,
  Clock,
  SlidersHorizontal,
  Edit2,
  Trash2,
  CheckCircle,
  TrendingUp,
  Box,
  RefreshCw,
  PlusCircle,
  MinusCircle,
  FolderPlus,
  Image as ImageIcon,
  Database,
  FileText,
  MapPin,
  ChevronRight
} from 'lucide-react';
import { Card } from '../../../components/ui/Card';
import { MobileSearchBar } from '../../../components/mobile/MobileSearchBar';
import { FloatingActionButton } from '../../../components/mobile/FloatingActionButton';
import { MobileFilterSheet, MobileFilterTrigger } from '../../../components/mobile/MobileFilterSheet';
import { MobileEmptyState } from '../../../components/mobile/MobileEmptyState';
import { MobileLoadingState } from '../../../components/mobile/MobileLoadingState';
import { ConfirmationDialog } from '../../../components/mobile/ConfirmationDialog';
import { MobileFormSection } from '../../../components/mobile/MobileForm';
import { Button } from '../../../components/ui/Button';
import { BarcodeScanner } from '../../../components/scanner/BarcodeScanner';
import { codeMatches } from '../../../lib/barcode/codeMatching';
import type { DetectedCode } from '../../../lib/barcode/scanner';
import { Badge } from '../../../components/ui/Badge';
import { getActiveExchangeRate, convertUSDtoVES, formatVES } from '../../../lib/currency';
import { isDecimalUnit, roundQuantity3, parseQuantity3Input } from '../../../lib/inventory/units';
import {
  BASE_PER_UNIT,
  baseToDecimalText,
  inferMeasureType,
  toBaseUnits,
  type MeasureType
} from '../../../lib/inventory/measure';
import {
  PRODUCT_SPREADSHEET_GUIDE,
  PRODUCT_SPREADSHEET_HEADERS,
  buildProductExportMatrix,
  formatIvaLabel,
  readProductImportWorksheet,
  resolveSpreadsheetMeasure,
  type ProductImportIssue
} from '../../../lib/inventory/productSpreadsheet';
import { QuantityModal } from '../../../components/modals/QuantityModal';
import {
  compressProductImage,
  formatBytes,
  normalizeProductImageMime,
  productImageMimeFromName,
  PRODUCT_IMAGE_MAX_INPUT_BYTES,
  type CompressedProductImage
} from '../../../lib/imageCompression';
import { getBusinessProfile } from '../../../lib/businessProfile';
import { createWorksheetWithBusinessHeader } from '../../../lib/reportUtils';
import { loadXlsx } from '../../../lib/xlsxLoader';
import { getProductThumbnailUrl, handleProductImageError } from '../../../lib/productImages';
import {
  fetchProductsFromSupabase,
  createProductInSupabase,
  updateProductInSupabase,
  deleteProductFromSupabase,
  updateProductStockInSupabase,
  recordInventoryAdjustmentInSupabase,
  uploadProductImage,
  deleteProductImage,
  fetchBranchesFromSupabase,
  isValidUuid,
  DbBranch,
  DbProduct
} from '../../../lib/supabase/db';
import { authenticatedFetch } from '../../../lib/supabase/api';

interface Product {
  id?: string;
  sku: string;
  name: string;
  barcode: string;
  category: string;
  brand: string;
  unit: string;
  currency: string;
  cost: number;
  price: number;
  priceWholesale: number;
  priceCustom: number;
  iva: string;
  ivaPercent: number | null;
  stock: number;
  minStock: number;
  status: string;
  expiry: string;
  expiryDate: string | null;
  isFeatured: boolean;
  measureType: MeasureType;
  basePerUnit: number;
  stockBase: number;
  minStockBase: number;
  branchId?: string;
  branchName?: string;
  image?: string;
}

const INVENTORY_PAGE_SIZE = 50;

function formatImportIssues(issues: ProductImportIssue[]): string {
  const visible = issues
    .slice(0, 6)
    .map((issue) => `Fila ${issue.row}: ${issue.messages.join(' ')}`);
  if (issues.length > visible.length) {
    visible.push(`… y ${issues.length - visible.length} fila(s) más con errores.`);
  }
  return visible.join(' | ');
}

export function Inventory() {
  const [products, setProducts] = useState<Product[]>([]);
  const [branches, setBranches] = useState<DbBranch[]>([]);
  const [selectedBranchFilter, setSelectedBranchFilter] = useState('all');
  const [newBranchId, setNewBranchId] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const [currentPage, setCurrentPage] = useState(1);
  /** Qué campo llenará la próxima lectura del escáner. */
  const [scannerTarget, setScannerTarget] = useState<'search' | 'barcode' | null>(null);
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [activeExchangeRate, setActiveExchangeRateState] = useState(() => getActiveExchangeRate());

  const loadProducts = async () => {
    setIsLoading(true);
    const [dbProds, dbBranches] = await Promise.all([
      fetchProductsFromSupabase(),
      fetchBranchesFromSupabase()
    ]);
    setBranches(dbBranches || []);

    const branchMap = new Map<string, string>();
    (dbBranches || []).forEach(b => {
      if (b.id) branchMap.set(b.id, b.name);
      if (b.code) branchMap.set(b.code, b.name);
    });

    const mappedProducts = (dbProds || []).map(p => {
      const bName = p.branch_id ? (branchMap.get(p.branch_id) || p.branch_id) : 'Sede Principal';
      const unit = p.unit || 'Unidad';
      const measureType = resolveSpreadsheetMeasure(unit, p.measure_type);
      const basePerUnit =
        Number(p.base_per_unit) > 0 ? Number(p.base_per_unit) : BASE_PER_UNIT[measureType];
      const stock = Number(p.stock) || 0;
      const minStock = Number(p.min_stock) || 0;
      let stockBase =
        p.stock_base === null || p.stock_base === undefined
          ? toBaseUnits(stock, measureType)
          : Math.max(0, Math.round(Number(p.stock_base) || 0));
      let minStockBase =
        p.min_stock_base === null || p.min_stock_base === undefined
          ? toBaseUnits(minStock, measureType)
          : Math.max(0, Math.round(Number(p.min_stock_base) || 0));
      // Filas anteriores al trigger de medida: reponer la base solo si la escala es la esperada.
      if (stockBase === 0 && stock > 0 && basePerUnit === BASE_PER_UNIT[measureType]) {
        stockBase = toBaseUnits(stock, measureType);
      }
      if (minStockBase === 0 && minStock > 0 && basePerUnit === BASE_PER_UNIT[measureType]) {
        minStockBase = toBaseUnits(minStock, measureType);
      }
      const ivaNumber =
        p.iva_percent === null || p.iva_percent === undefined ? null : Number(p.iva_percent);
      const ivaPercent = ivaNumber !== null && Number.isFinite(ivaNumber) ? ivaNumber : null;
      const expiryDate = p.expiry_date ? String(p.expiry_date).slice(0, 10) : null;
      return {
        id: p.id,
        sku: p.sku,
        name: p.name,
        barcode: p.barcode || '',
        category: p.category || 'General',
        brand: p.brand || 'Genérica',
        unit,
        currency: 'Dólar (USD)',
        cost: Number(p.cost_usd) || 0,
        price: Number(p.price_usd) || 0,
        priceWholesale: Number(p.price_wholesale_usd) || 0,
        priceCustom: Number(p.price_custom_usd) || 0,
        iva: formatIvaLabel(ivaPercent),
        ivaPercent,
        stock,
        minStock,
        status: p.status || 'Activo',
        expiry: expiryDate || '—',
        expiryDate,
        isFeatured: Boolean(p.is_featured),
        measureType,
        basePerUnit,
        stockBase,
        minStockBase,
        branchId: p.branch_id || '',
        branchName: bName,
        image: p.image_url
      };
    });
    setProducts(mappedProducts);
    setCategories(Array.from(new Set(mappedProducts.map((product) => product.category).filter(Boolean))));
    setBrands(Array.from(new Set(['Genérica', 'Monroe', 'Duncan', 'Castrol', 'Sony', 'Samsung', 'Nike', 'Adidas', ...mappedProducts.map(p => p.brand).filter(Boolean)])));
    setIsLoading(false);
  };

  useEffect(() => {
    loadProducts();

    const handleRateChange = (e: Event) => {
      const customEvent = e as CustomEvent<{ rate: number }>;
      if (customEvent.detail?.rate) {
        setActiveExchangeRateState(customEvent.detail.rate);
      }
    };
    window.addEventListener('frenyer:rate-changed', handleRateChange);
    return () => window.removeEventListener('frenyer:rate-changed', handleRateChange);
  }, []);
  
  // Modals state
  const [isManagementOpen, setIsManagementOpen] = useState(false);
  const modalFileInputRef = useRef<HTMLInputElement>(null);
  const [exportFilterOption, setExportFilterOption] = useState('all');
  const [selectedImportFile, setSelectedImportFile] = useState<File | null>(null);
  const [convertBcvBsToUsd, setConvertBcvBsToUsd] = useState(false);
  const [isSubmittingImport, setIsSubmittingImport] = useState(false);

  // Brand & Category modal state
  const [brandCategoryModalProduct, setBrandCategoryModalProduct] = useState<Product | null>(null);
  const [modalCategory, setModalCategory] = useState('');
  const [modalBrand, setModalBrand] = useState('');

  const handleOpenBrandCategoryModal = (p: Product) => {
    setBrandCategoryModalProduct(p);
    setModalCategory(p.category || 'General');
    setModalBrand(p.brand || 'Genérica');
  };

  const handleSaveBrandCategory = async () => {
    if (!brandCategoryModalProduct) return;
    setIsSaving(true);
    try {
      const updatedData = {
        category: modalCategory.trim() || 'General',
        brand: modalBrand.trim() || 'Genérica'
      };

      const res = await updateProductInSupabase(brandCategoryModalProduct.sku, updatedData);
      if (res.success) {
        showToast(`Marca y Categoría actualizadas para ${brandCategoryModalProduct.sku}.`);
        setProducts(prev => prev.map(p => p.sku === brandCategoryModalProduct.sku ? { ...p, ...updatedData } : p));
        await loadProducts();
        setBrandCategoryModalProduct(null);
      } else {
        showToast(`Error al actualizar: ${res.error || 'Verifica permisos'}`, 'info');
      }
    } catch (err: any) {
      showToast(`Error: ${err?.message || 'Error en servidor'}`, 'info');
    } finally {
      setIsSaving(false);
    }
  };

  const handleExecuteExportModal = () => {
    let list = [...products];
    if (exportFilterOption === 'in_stock') {
      list = list.filter(p => p.stock > 0);
    } else if (exportFilterOption === 'out_of_stock') {
      list = list.filter(p => p.stock <= 0);
    } else if (exportFilterOption.startsWith('cat_')) {
      const catName = exportFilterOption.replace('cat_', '');
      list = list.filter(p => p.category === catName);
    }
    void triggerExcelDownload(list, 'inventario_exportado.xlsx');
    setIsManagementOpen(false);
  };

  const handleExecuteModalImport = async () => {
    if (!selectedImportFile) return;
    // Límites de entrada antes de parsear: el parser xlsx@0.18.5 tiene ReDoS
    // y prototype pollution conocidos (ver auditoría de seguridad).
    const maxImportBytes = 5 * 1024 * 1024;
    const maxImportRows = 5000;
    if (selectedImportFile.size > maxImportBytes) {
      showToast('El archivo supera 5 MB. Divide la importación en partes más pequeñas.', 'info');
      return;
    }
    setIsSubmittingImport(true);
    let importedCount = 0;
    try {
      const XLSX = await loadXlsx();
      const data = await selectedImportFile.arrayBuffer();
      const workbook = XLSX.read(data, { cellDates: true });
      const firstSheetName = workbook.SheetNames[0];
      const worksheet = workbook.Sheets[firstSheetName];
      if (!worksheet || !worksheet['!ref']) {
        throw new Error('La hoja del archivo está vacía.');
      }
      const range = XLSX.utils.decode_range(worksheet['!ref']);
      const rowCount = range.e.r - range.s.r + 1;
      if (rowCount > maxImportRows) {
        throw new Error(`El archivo tiene ${rowCount} filas y el máximo es ${maxImportRows}. Divídelo en partes.`);
      }

      // Validar todas las filas antes de escribir: si hay errores no se guarda nada.
      const parsed = readProductImportWorksheet(worksheet, {
        activeExchangeRate,
        convertLegacyBsToUsd: convertBcvBsToUsd,
        branches
      });
      if (parsed.errors.length > 0) {
        throw new Error(
          `Se detectaron ${parsed.errors.length} fila(s) con errores y no se guardó ningún producto. ${formatImportIssues(parsed.errors)}`
        );
      }
      if (parsed.products.length === 0) {
        throw new Error('El archivo no contiene filas de productos para importar.');
      }

      for (const row of parsed.products) {
        const sku =
          row.sku ||
          `PRD-${crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
        const dbProductPayload: DbProduct = {
          sku,
          name: row.name,
          barcode: row.barcode || '',
          category: row.category,
          brand: row.brand,
          unit: row.unit,
          measure_type: row.measureType,
          base_per_unit: row.basePerUnit,
          cost_usd: row.costUsd,
          price_usd: row.priceUsd,
          price_wholesale_usd: row.priceWholesaleUsd,
          price_custom_usd: row.priceCustomUsd,
          iva_percent: row.ivaPercent,
          expiry_date: row.expiryDate,
          stock: row.stock,
          stock_base: row.stockBase,
          min_stock: row.minStock,
          min_stock_base: row.minStockBase,
          status: row.status,
          is_featured: row.isFeatured,
          branch_id: row.branchId,
          image_url: row.imageUrl || undefined
        };

        const result = await createProductInSupabase(dbProductPayload);
        if (!result.success) {
          throw new Error(
            `No se pudo guardar el producto ${sku}: ${result.error || 'error del servidor'}`
          );
        }
        importedCount++;
      }

      showToast(`Se importaron ${importedCount} productos correctamente.`);
      await loadProducts();
      setIsManagementOpen(false);
      setSelectedImportFile(null);
      if (modalFileInputRef.current) modalFileInputRef.current.value = '';
    } catch (err: any) {
      const prefix =
        importedCount > 0 ? `Se guardaron ${importedCount} producto(s) antes del error. ` : '';
      showToast(
        'Error al importar archivo: ' + prefix + (err?.message || 'Formato no válido'),
        'info'
      );
    } finally {
      setIsSubmittingImport(false);
    }
  };

  const handleDownloadTemplate = () => {
    const bName = getBusinessProfile().businessName.replace(/[^a-zA-Z0-9]/g, '_');
    void triggerExcelTemplateDownload(`plantilla_inventario_${bName}.xlsx`);
  };
  
  // Product Creation/Edition Modal
  const [isNewProductOpen, setIsNewProductOpen] = useState(false);
  const [deleteSku, setDeleteSku] = useState<string | null>(null);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [editingSku, setEditingSku] = useState<string | null>(null);

  // Dynamic Categories State
  const [categories, setCategories] = useState<string[]>([]);
  const [isAddCategoryOpen, setIsAddCategoryOpen] = useState(false);
  const [newCategoryInput, setNewCategoryInput] = useState('');

  // Dynamic Brands State
  const [brands, setBrands] = useState<string[]>(['Genérica']);
  const [newBrand, setNewBrand] = useState('Genérica');
  const [isAddBrandOpen, setIsAddBrandOpen] = useState(false);
  const [newBrandInput, setNewBrandInput] = useState('');

  // Dynamic Units State
  const [units, setUnits] = useState<string[]>([
    'Unidad', 'Pieza', 'Paquete', 'Caja', 'Docena', 'Kilogramo',
    'Gramo', 'Litro', 'Mililitro', 'Metro', 'Centímetro', 'Rollo',
    'Set / Juego', 'Bulto', 'Resma'
  ]);
  const [newUnit, setNewUnit] = useState('Unidad');
  const [isAddUnitOpen, setIsAddUnitOpen] = useState(false);
  const [newUnitInput, setNewUnitInput] = useState('');
  
  // Quick Stock Adjustment Modal
  const [adjustingProduct, setAdjustingProduct] = useState<Product | null>(null);
  const [adjustAmount, setAdjustAmount] = useState('1');
  const [adjustType, setAdjustType] = useState<'add' | 'deduct' | 'set'>('add');

  // Pantalla de captura de cantidades fraccionadas en inventario.
  const [measureTarget, setMeasureTarget] = useState<'stock' | 'minStock' | 'adjust' | null>(null);

  // Menú rápido del producto en móvil (ajustar stock / historial / editar)
  const [mobileSheetProduct, setMobileSheetProduct] = useState<Product | null>(null);

  /** En pantallas angostas la fila abre el menú rápido; en escritorio no hace nada. */
  const openMobileProductSheet = (product: Product) => {
    if (typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches) {
      setMobileSheetProduct(product);
    }
  };

  // New Product / Edit Form State matching Mockup exactly
  const [newName, setNewName] = useState('');
  const [newBarcode, setNewBarcode] = useState('');
  const [newCategory, setNewCategory] = useState('Sin categoría');
  const [newBrandState, setNewBrandState] = useState('Genérica'); // alias or use newBrand directly

  const [newCost, setNewCost] = useState('0');
  const [newPrice, setNewPrice] = useState('0');
  const [newPriceWholesale, setNewPriceWholesale] = useState('0');
  const [newPriceCustom, setNewPriceCustom] = useState('0');
  const [newIva, setNewIva] = useState('16');
  const [newStock, setNewStock] = useState('3');
  const [newMinStock, setNewMinStock] = useState('3');
  const [newStatus, setNewStatus] = useState('Activo');
  const [newExpiry, setNewExpiry] = useState('');
  const [newFeatured, setNewFeatured] = useState(false);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  /** Vista previa local de la imagen ya comprimida (aún no subida). */
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [pendingImage, setPendingImage] = useState<CompressedProductImage | null>(null);
  const [isImageProcessing, setIsImageProcessing] = useState(false);
  const [isImageUploading, setIsImageUploading] = useState(false);
  const [editingProductId, setEditingProductId] = useState<string | null>(null);
  const imageFileInputRef = useRef<HTMLInputElement>(null);

  /** UUID para la ficha nueva: organiza la imagen antes de insertar el producto. */
  const newProductUuid = () => {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
  };

  const resetImageField = (keepStoredUrl = false) => {
    if (!keepStoredUrl) setImageUrl(null);
    setImagePreview(null);
    setPendingImage(null);
    if (imageFileInputRef.current) imageFileInputRef.current.value = '';
  };

  /**
   * Selección de foto: valida tipo/tamaño, comprime en el navegador (WebP/JPEG,
   * máximo 800 px) y deja la previsualización lista. La subida ocurre al guardar.
   */
  const handleProductImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const mime = normalizeProductImageMime(file.type) || productImageMimeFromName(file.name);
    if (!mime) {
      showToast('Formato no válido. Usa JPG, PNG, WEBP o HEIC/HEIF.', 'info');
      e.target.value = '';
      return;
    }
    if (file.size > PRODUCT_IMAGE_MAX_INPUT_BYTES) {
      showToast(`La imagen pesa ${formatBytes(file.size)}; el máximo es 5 MB.`, 'info');
      e.target.value = '';
      return;
    }

    setIsImageProcessing(true);
    try {
      const compressed = await compressProductImage(file);
      setPendingImage(compressed);
      setImagePreview(compressed.dataUrl);
      showToast(
        `Foto optimizada a ${compressed.mimeType === 'image/webp' ? 'WebP' : 'JPEG'} (${formatBytes(compressed.bytes)}).`
      );
    } catch (err: any) {
      setPendingImage(null);
      setImagePreview(null);
      const isHeic = mime === 'image/heic' || mime === 'image/heif';
      showToast(
        isHeic
          ? 'El navegador no puede leer HEIC/HEIF. Convierte la foto a JPG, PNG o WebP.'
          : err?.message || 'No se pudo procesar la imagen.',
        'info'
      );
    } finally {
      setIsImageProcessing(false);
      e.target.value = '';
    }
  };

  // Export filters
  const [exportCategory, setExportCategory] = useState('Todas');
  const [exportStockLevel, setExportStockLevel] = useState('Todo');

  // Notifications
  const [toast, setToast] = useState<{ type: 'success' | 'info'; message: string } | null>(null);

  const showToast = (message: string, type: 'success' | 'info' = 'success') => {
    setToast({ type, message });
    const duration =
      type === 'info' ? Math.min(15000, Math.max(4000, message.length * 55)) : 3000;
    setTimeout(() => setToast(null), duration);
  };

  /** Lectura del escáner: llena el código de barras del formulario o la búsqueda. */
  const handleScannedCode = (code: DetectedCode) => {
    if (scannerTarget === 'barcode') {
      setNewBarcode(code.value);
      return;
    }
    setSearchTerm(code.value);
    const match = products.find((product) =>
      codeMatches(code.value, [product.barcode, product.sku])
    );
    if (!match) {
      showToast('Código no registrado. Puedes crear el producto con ese código.', 'info');
    }
  };

  // 1. Dynamic Statistics
  const { totalProducts, totalUnities, totalCostValue, totalPvpValue } = useMemo(() => {
    let unities = 0;
    let costValue = 0;
    let pvpValue = 0;
    for (const p of products) {
      unities += p.stock;
      costValue += p.stock * p.cost;
      pvpValue += p.stock * p.price;
    }
    return {
      totalProducts: products.length,
      totalUnities: unities,
      totalCostValue: costValue,
      totalPvpValue: pvpValue
    };
  }, [products]);

  // Filtered list for search bar and branch selector (búsqueda diferida)
  const filteredProducts = useMemo(() => {
    const query = deferredSearchTerm.trim().toLowerCase();
    return products.filter(p => {
      const matchesSearch =
        query === '' ||
        p.sku.toLowerCase().includes(query) ||
        p.name.toLowerCase().includes(query) ||
        p.category.toLowerCase().includes(query) ||
        (p.branchName && p.branchName.toLowerCase().includes(query)) ||
        p.barcode.toLowerCase().includes(query);

      const matchesBranch =
        selectedBranchFilter === 'all' ||
        p.branchId === selectedBranchFilter ||
        p.branchName === selectedBranchFilter;

      return matchesSearch && matchesBranch;
    });
  }, [products, deferredSearchTerm, selectedBranchFilter]);

  // Reinicia la paginación cuando cambia el conjunto filtrado.
  useEffect(() => {
    setCurrentPage(1);
  }, [deferredSearchTerm, selectedBranchFilter]);

  const totalFiltered = filteredProducts.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / INVENTORY_PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const pagedProducts = useMemo(
    () =>
      filteredProducts.slice(
        (safePage - 1) * INVENTORY_PAGE_SIZE,
        safePage * INVENTORY_PAGE_SIZE
      ),
    [filteredProducts, safePage]
  );
  const pageStart = totalFiltered === 0 ? 0 : (safePage - 1) * INVENTORY_PAGE_SIZE + 1;
  const pageEnd = Math.min(safePage * INVENTORY_PAGE_SIZE, totalFiltered);

  // Filtered list for preview & export inside Management Modal
  const previewProducts = useMemo(
    () =>
      products.filter(p => {
        const matchesCat = exportCategory === 'Todas' || p.category === exportCategory;
        const matchesStock = exportStockLevel === 'Todo' ||
          (exportStockLevel === 'Bajo' && p.stock <= 10 && p.stock > 0) ||
          (exportStockLevel === 'Agotado' && p.stock === 0);
        return matchesCat && matchesStock;
      }),
    [products, exportCategory, exportStockLevel]
  );

  const { exportProductCount, exportUnities, exportCostVal, exportPvpVal } = useMemo(() => {
    let unities = 0;
    let cost = 0;
    let pvp = 0;
    for (const p of previewProducts) {
      unities += p.stock;
      cost += p.stock * p.cost;
      pvp += p.stock * p.price;
    }
    return {
      exportProductCount: previewProducts.length,
      exportUnities: unities,
      exportCostVal: cost,
      exportPvpVal: pvp
    };
  }, [previewProducts]);

  // 2. Open Product creation handle
  const handleOpenNewProduct = () => {
    setEditingSku(null);
    setNewName('');
    setNewBarcode('');
    setNewCategory('Sin categoría');
    setNewBrand('Genérica');
    setNewUnit('Unidad');
    setNewCost('0');
    setNewPrice('0');
    setNewPriceWholesale('0');
    setNewPriceCustom('0');
    setNewIva('16');
    setNewStock('3');
    setNewMinStock('3');
    setNewStatus('Activo');
    setNewExpiry('');
    setNewFeatured(false);
    const validFirstBranch = branches.find(b => isValidUuid(b.id));
    setNewBranchId(validFirstBranch ? validFirstBranch.id! : '');
    setEditingProductId(null);
    resetImageField();
    setIsNewProductOpen(true);
  };

  // 3. Open Product edition handle
  const handleEditProductClick = (p: Product) => {
    setEditingSku(p.sku);
    setNewName(p.name);
    setNewBarcode(p.barcode);
    setNewCategory(p.category);
    setNewBrand(p.brand || 'Genérica');
    setNewUnit(p.unit || 'Unidad');
    setNewCost(p.cost.toString());
    setNewPrice(p.price.toString());
    setNewPriceWholesale((p.priceWholesale || 0).toString());
    setNewPriceCustom((p.priceCustom || 0).toString());
    setNewIva(p.ivaPercent === null ? '' : String(p.ivaPercent));
    setNewStock(p.stock.toString());
    setNewMinStock(p.minStock.toString());
    setNewStatus(p.status);
    setNewExpiry(p.expiryDate || '');
    setNewFeatured(p.isFeatured);
    setNewBranchId(isValidUuid(p.branchId) ? p.branchId! : '');
    setEditingProductId(p.id || null);
    setImagePreview(null);
    setPendingImage(null);
    if (imageFileInputRef.current) imageFileInputRef.current.value = '';
    setImageUrl(p.image || null);
    setIsNewProductOpen(true);
  };

  // 4. Save/Update product (la foto se sube comprimida al Storage antes de guardar la ficha)
  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || isImageProcessing) return;

    setIsSaving(true);
    let targetSku = editingSku;

    if (!targetSku) {
      // Generated automatically upon saving!
      const prefix = newCategory === 'Sin categoría' ? 'PRO' : newCategory.slice(0, 3).toUpperCase();
      const matches = products.filter(p => p.sku.startsWith(`${prefix}-`));
      let nextNum = 1;
      if (matches.length > 0) {
        const suffixes = matches.map(p => {
          const parts = p.sku.split('-');
          const num = parseInt(parts[1]);
          return isNaN(num) ? 0 : num;
        });
        nextNum = Math.max(...suffixes) + 1;
      }
      targetSku = `${prefix}-${nextNum.toString().padStart(4, '0')}`;
    }

    const sanitizedBranchId = isValidUuid(newBranchId) ? newBranchId : undefined;

    // Producto destino para organizar la imagen: en edición ya existe; en alta
    // se genera el mismo UUID que se insertará en la ficha.
    const targetProductId = editingSku
      ? editingProductId || products.find(p => p.sku === editingSku)?.id
      : (pendingImage ? newProductUuid() : undefined);

    let finalImageUrl: string | null = imageUrl;
    let uploadedImageUrl: string | null = null;
    if (pendingImage && targetProductId) {
      setIsImageUploading(true);
      const upload = await uploadProductImage({
        productId: targetProductId,
        dataUrl: pendingImage.dataUrl,
        mimeType: pendingImage.mimeType
      });
      setIsImageUploading(false);
      if (upload.success && upload.url) {
        finalImageUrl = upload.url;
        uploadedImageUrl = upload.url;
      } else {
        showToast(`No se pudo subir la foto: ${upload.error || 'error de red'}. Se conserva la anterior.`, 'info');
      }
    }

    const existingMeasure = editingSku
      ? products.find(p => p.sku === editingSku)?.measureType
      : undefined;
    const measureType: MeasureType =
      inferMeasureType(newUnit) !== 'UNIDAD'
        ? inferMeasureType(newUnit)
        : existingMeasure || 'UNIDAD';
    const basePerUnit = BASE_PER_UNIT[measureType];
    const stockValue = measureType !== 'UNIDAD' ? parseQuantity3Input(newStock) : Math.round(Number(newStock) || 0);
    const minStockValue = measureType !== 'UNIDAD' ? parseQuantity3Input(newMinStock) : Math.round(Number(newMinStock) || 0);
    const parsedIvaPercent = newIva === '' ? null : Number(newIva);
    const ivaPercent =
      parsedIvaPercent !== null && Number.isFinite(parsedIvaPercent) ? parsedIvaPercent : null;

    const payload: DbProduct = {
      sku: targetSku,
      name: newName.trim(),
      barcode: newBarcode.trim() || undefined,
      category: newCategory || 'General',
      brand: newBrand || 'Genérica',
      branch_id: sanitizedBranchId,
      unit: newUnit || 'Unidad',
      measure_type: measureType,
      base_per_unit: basePerUnit,
      cost_usd: parseFloat(newCost) || 0,
      price_usd: parseFloat(newPrice) || 0,
      price_wholesale_usd: parseFloat(newPriceWholesale) || 0,
      price_custom_usd: parseFloat(newPriceCustom) || 0,
      iva_percent: ivaPercent,
      expiry_date: newExpiry.trim() || null,
      is_featured: newFeatured,
      // Kilogramo/Metro admiten existencia con decimales (ej. 1.25 kg)
      stock: stockValue,
      stock_base: Math.round(stockValue * basePerUnit),
      min_stock: minStockValue,
      min_stock_base: Math.round(minStockValue * basePerUnit),
      status: newStatus,
      // null explícito = foto quitada; el servidor borra la anterior del bucket.
      image_url: (finalImageUrl ?? null) as any
    };
    if (!editingSku && targetProductId) {
      payload.id = targetProductId;
    }

    let saved = false;
    if (editingSku) {
      const res = await updateProductInSupabase(editingSku, payload);
      saved = res.success;
      if (res.success) {
        showToast(`Producto ${targetSku} actualizado correctamente.`);
      } else {
        showToast(`Error al actualizar: ${res.error || 'Verifica los datos'}`, 'info');
      }
    } else {
      const res = await createProductInSupabase(payload);
      saved = res.success;
      if (res.success) {
        showToast(`Producto ${targetSku} guardado correctamente.`);
      } else {
        showToast(`Error al guardar: ${res.error || 'Verifica los datos'}`, 'info');
      }
    }

    if (saved) {
      setImageUrl(finalImageUrl);
      setImagePreview(null);
      setPendingImage(null);
      setEditingProductId(null);
      await loadProducts();
      setIsNewProductOpen(false);
      setEditingSku(null);
    } else if (uploadedImageUrl) {
      // La ficha no se guardó: no dejar la imagen recién subida como huérfana.
      await deleteProductImage(uploadedImageUrl);
    }

    setIsSaving(false);
  };

  // 5. Add custom category
  const handleAddCategory = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCategoryInput.trim()) return;

    if (categories.some(c => c.toLowerCase() === newCategoryInput.trim().toLowerCase())) {
      showToast('Esta categoría ya existe.', 'info');
      return;
    }

    setCategories([...categories, newCategoryInput.trim()]);
    setNewCategory(newCategoryInput.trim());
    setNewCategoryInput('');
    setIsAddCategoryOpen(false);
    showToast('Categoría agregada correctamente.');
  };

  // 5.b Add custom brand
  const handleAddBrand = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBrandInput.trim()) return;

    if (brands.some(b => b.toLowerCase() === newBrandInput.trim().toLowerCase())) {
      showToast('Esta marca ya existe.', 'info');
      return;
    }

    setBrands([...brands, newBrandInput.trim()]);
    setNewBrand(newBrandInput.trim());
    setNewBrandInput('');
    setIsAddBrandOpen(false);
    showToast('Marca agregada correctamente.');
  };

  // 5.c Add custom unit
  const handleAddUnit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUnitInput.trim()) return;

    if (units.some(u => u.toLowerCase() === newUnitInput.trim().toLowerCase())) {
      showToast('Esta unidad ya existe.', 'info');
      return;
    }

    setUnits([...units, newUnitInput.trim()]);
    setNewUnit(newUnitInput.trim());
    setNewUnitInput('');
    setIsAddUnitOpen(false);
    showToast('Unidad agregada correctamente.');
  };

  // 6. Delete Product
  const handleDeleteProduct = async (sku: string) => {
    setProducts(prev => prev.filter(p => p.sku !== sku));
    const res = await deleteProductFromSupabase(sku);
    if (res.success) {
      showToast(`Producto ${sku} eliminado correctamente.`);
      await loadProducts();
    } else {
      showToast(`Error al eliminar: ${res.error || 'Verifica permisos'}`, 'info');
      await loadProducts();
    }
    setIsDeleteOpen(false);
    setDeleteSku(null);
  };

  // 7. Stock adjustment
  const handleSaveAdjustment = async () => {
    if (!adjustingProduct) return;
    // Kilogramo/Metro admiten ajuste con decimales (ej. +0.5 kg)
    const numberAmount = isDecimalUnit(adjustingProduct.unit)
      ? parseQuantity3Input(adjustAmount)
      : parseInt(adjustAmount, 10);
    if (isNaN(numberAmount) || numberAmount < 0) {
      showToast('Ingrese una cantidad válida.', 'info');
      return;
    }
    const amount = numberAmount;
    let finalStock = adjustingProduct.stock;
    let adjType: 'ENTRADA' | 'SALIDA' | 'CORRECCION' = 'CORRECCION';
    let qtyForMov = amount;

    if (adjustType === 'add') {
      finalStock += amount;
      adjType = 'ENTRADA';
      qtyForMov = amount;
    } else if (adjustType === 'deduct') {
      finalStock = Math.max(0, finalStock - amount);
      adjType = 'SALIDA';
      qtyForMov = amount;
    } else {
      finalStock = amount;
      adjType = 'CORRECCION';
      qtyForMov = amount;
    }

    // Kilogramo/Metro: evita colas flotantes (4.500000001) al sumar decimales
    finalStock = roundQuantity3(finalStock);

    // Actualizar directamente en base de datos y registrar en Kárdex
    const res = await recordInventoryAdjustmentInSupabase({
      sku: adjustingProduct.sku,
      product_name: adjustingProduct.name,
      adjustment_type: adjType,
      quantity: qtyForMov,
      reason: `Ajuste manual de existencia (${adjustType === 'add' ? 'Aumento' : adjustType === 'deduct' ? 'Deducción' : 'Corrección a ' + finalStock})`,
      notes: `Stock anterior: ${adjustingProduct.stock}, nuevo stock: ${finalStock}`
    });

    if (res.success) {
      showToast(`Stock de ${adjustingProduct.sku} actualizado a ${finalStock}.`);
      setProducts(prev => prev.map(p => p.sku === adjustingProduct.sku ? { ...p, stock: finalStock } : p));
      await loadProducts();
      setAdjustingProduct(null);
    } else {
      // Fallback a actualización directa
      const ok = await updateProductStockInSupabase(adjustingProduct.sku, finalStock);
      if (ok) {
        showToast(`Stock de ${adjustingProduct.sku} actualizado a ${finalStock}.`);
        setProducts(prev => prev.map(p => p.sku === adjustingProduct.sku ? { ...p, stock: finalStock } : p));
        await loadProducts();
        setAdjustingProduct(null);
      } else {
        showToast(`Error al actualizar stock: ${res.error || 'Verifica la conexión.'}`, 'info');
      }
    }
  };

  // History modal state
  const [historyModalProduct, setHistoryModalProduct] = useState<Product | null>(null);
  const [productMovements, setProductMovements] = useState<any[]>([]);
  const [isLoadingMovements, setIsLoadingMovements] = useState(false);

  const handleOpenHistoryModal = async (p: Product) => {
    setHistoryModalProduct(p);
    setIsLoadingMovements(true);
    try {
      const res = await authenticatedFetch('/api/inventory/movements');
      if (res.ok) {
        const json = await res.json();
        const allMovs = json.data || [];
        const filtered = allMovs.filter((m: any) => m.sku === p.sku);
        setProductMovements(filtered);
      } else {
        setProductMovements([]);
      }
    } catch {
      setProductMovements([]);
    } finally {
      setIsLoadingMovements(false);
    }
  };

  // Exportar el catálogo con la planilla única de 24 columnas.
  const triggerExcelDownload = async (itemsList: Product[], fileName: string) => {
    try {
      const XLSX = await loadXlsx();
      const dataMatrix = buildProductExportMatrix(
        itemsList.map((p) => ({
          sku: p.sku,
          name: p.name,
          barcode: p.barcode,
          category: p.category,
          brand: p.brand,
          unit: p.unit,
          measureType: p.measureType,
          basePerUnit: p.basePerUnit,
          cost: p.cost,
          price: p.price,
          priceWholesale: p.priceWholesale,
          priceCustom: p.priceCustom,
          ivaPercent: p.ivaPercent,
          stock: p.stock,
          stockBase: p.stockBase,
          minStock: p.minStock,
          minStockBase: p.minStockBase,
          status: p.status,
          isFeatured: p.isFeatured,
          expiryDate: p.expiryDate,
          branchName: p.branchId ? p.branchName || '' : '',
          branchId: p.branchId || '',
          image: p.image || ''
        }))
      );

      const worksheet = await createWorksheetWithBusinessHeader(
        'Catálogo Maestro de Inventario',
        dataMatrix,
        { isAOA: true }
      );
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Inventario');
      XLSX.writeFile(workbook, fileName);
      showToast(`Archivo Excel ${fileName} generado y descargado con éxito.`);
    } catch {
      showToast('Error al generar el archivo Excel.', 'info');
    }
  };

  // Plantilla con la misma planilla única y hojas de referencia del catálogo.
  const triggerExcelTemplateDownload = async (fileName: string) => {
    try {
      const XLSX = await loadXlsx();
      const workbook = XLSX.utils.book_new();

      const makeReferenceSheet = (
        columns: string[],
        rows: Array<Record<string, string>>
      ): WorkSheet =>
        rows.length > 0
          ? XLSX.utils.json_to_sheet(rows, { header: columns })
          : XLSX.utils.aoa_to_sheet([columns]);

      // Hoja 1: Plantilla_Inventario con las 24 columnas canónicas.
      const wsInventory = XLSX.utils.aoa_to_sheet([[...PRODUCT_SPREADSHEET_HEADERS]]);
      XLSX.utils.book_append_sheet(workbook, wsInventory, 'Plantilla_Inventario');

      // Hojas de referencia para llenar los campos de texto.
      const wsCategories = makeReferenceSheet(
        ['Categorías Registradas'],
        categories.map((category) => ({ 'Categorías Registradas': category }))
      );
      XLSX.utils.book_append_sheet(workbook, wsCategories, 'Categorias_Referencia');

      const wsBrands = makeReferenceSheet(
        ['Marcas Registradas'],
        brands.map((brand) => ({ 'Marcas Registradas': brand }))
      );
      XLSX.utils.book_append_sheet(workbook, wsBrands, 'Marcas_Referencia');

      const wsUnits = makeReferenceSheet(
        ['Unidades Registradas'],
        units.map((unit) => ({ 'Unidades Registradas': unit }))
      );
      XLSX.utils.book_append_sheet(workbook, wsUnits, 'Unidades_Referencia');

      const wsBranches = makeReferenceSheet(
        ['Sucursal ID', 'Código', 'Nombre', 'Estado'],
        branches.map((branch) => ({
          'Sucursal ID': branch.id || '',
          Código: branch.code || '',
          Nombre: branch.name || '',
          Estado: branch.status || ''
        }))
      );
      XLSX.utils.book_append_sheet(workbook, wsBranches, 'Sucursales_Referencia');

      // Guía completa: una fila por cada columna de la planilla.
      const wsGuide = XLSX.utils.json_to_sheet(PRODUCT_SPREADSHEET_GUIDE);
      XLSX.utils.book_append_sheet(workbook, wsGuide, 'Guia_Instrucciones');

      XLSX.writeFile(workbook, fileName);
      showToast(`Plantilla Excel ${fileName} descargada con éxito.`);
    } catch {
      showToast('Error al generar la plantilla Excel.', 'info');
    }
  };

  // Pantalla de captura abierta desde el formulario o desde el ajuste rápido.
  // Solo captura la cantidad: no limita por stock porque los ajustes pueden aumentar.
  const measureModal = (() => {
    if (!measureTarget) return null;
    if (measureTarget === 'adjust') {
      if (!adjustingProduct) return null;
      const type = inferMeasureType(adjustingProduct.unit);
      return {
        type,
        productName: adjustingProduct.name,
        sku: adjustingProduct.sku,
        title: 'Cantidad del ajuste',
        initialBase: toBaseUnits(parseQuantity3Input(adjustAmount), type),
        apply: (base: number) => setAdjustAmount(baseToDecimalText(base, type))
      };
    }
    const type = inferMeasureType(newUnit);
    const rawValue = measureTarget === 'stock' ? newStock : newMinStock;
    return {
      type,
      productName: newName.trim() || 'Producto sin nombre',
      sku: undefined as string | undefined,
      title: measureTarget === 'stock' ? 'Existencia en inventario' : 'Stock mínimo',
      initialBase: toBaseUnits(parseQuantity3Input(rawValue), type),
      apply: (base: number) => {
        const text = baseToDecimalText(base, type);
        if (measureTarget === 'stock') setNewStock(text);
        else setNewMinStock(text);
      }
    };
  })();

  return (
    <div className="content">
      {/* Toast Notification */}
      {toast && (
        <div
          style={{
            position: 'fixed',
            top: 24,
            right: 24,
            background: toast.type === 'success' ? '#237d5f' : '#8b78e8',
            color: 'white',
            padding: '12px 20px',
            borderRadius: 8,
            boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
            zIndex: 1010,
            fontSize: 13,
            fontWeight: 600,
            display: 'flex',
            alignItems: 'flex-start',
            gap: 8,
            maxWidth: 'min(560px, calc(100vw - 32px))',
            lineHeight: 1.4,
            wordBreak: 'break-word'
          }}
        >
          <CheckCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
          {toast.message}
        </div>
      )}

      {/* Main Header */}
      <div className="page-head inv-page-head" style={{ marginBottom: 12 }}>
        <div>
          <h1 style={{ fontWeight: 700, fontSize: 24, color: 'var(--text)' }}>
            Productos e inventario
          </h1>
          <p className="inv-head-sub" style={{ margin: 0, color: 'var(--muted)', fontSize: 13 }}>
            Precios base registrados en USD ($) · Conversión automática en venta según tasa diaria
          </p>
        </div>

        <div className="actions inv-head-actions" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Button
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              background: '#fff',
              color: 'var(--text)',
              borderColor: 'var(--border)',
              fontWeight: 600
            }}
            onClick={() => {
              setIsManagementOpen(true);
            }}
          >
            <FileSpreadsheet size={16} style={{ color: '#e36f6f' }} />
            <span>Gestión<span className="inv-only-desktop"> de Inventario</span></span>
          </Button>
          <Button variant="primary" onClick={handleOpenNewProduct}>
            <Plus size={16} /> <span>Nuevo producto</span>
          </Button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-4 inv-kpis" style={{ marginBottom: 16 }}>
        <Card>
          <div className="kpi-label">
            <span className="inv-only-mobile">Productos</span>
            <span className="inv-only-desktop">Productos Registrados</span>
          </div>
          <div className="kpi-value">{totalProducts}</div>
          <span className="muted small">Modelado de catálogo único</span>
        </Card>
        <Card>
          <div className="kpi-label">
            <span className="inv-only-mobile">Unidades</span>
            <span className="inv-only-desktop">Existencias en Físico</span>
          </div>
          <div className="kpi-value">{totalUnities}</div>
          <span className="muted small">Unidades consolidadas</span>
        </Card>
        <Card>
          <div className="kpi-label">
            <span className="inv-only-mobile">Costo</span>
            <span className="inv-only-desktop">Valoración Total (Costo)</span>
          </div>
          <div className="kpi-value">$ {totalCostValue.toLocaleString(undefined, { minimumFractionDigits: 2 })}</div>
          <span className="muted small" style={{ color: '#15803D', fontWeight: 600 }}>
            ≈ {formatVES(convertUSDtoVES(totalCostValue, activeExchangeRate))}
          </span>
        </Card>
        <Card>
          <div className="kpi-label">
            <span className="inv-only-mobile">PVP</span>
            <span className="inv-only-desktop">Valoración Estimada (PVP)</span>
          </div>
          <div className="kpi-value" style={{ color: 'var(--brand-700)' }}>$ {totalPvpValue.toLocaleString(undefined, { minimumFractionDigits: 2 })}</div>
          <span className="muted small" style={{ color: '#15803D', fontWeight: 600 }}>
            ≈ {formatVES(convertUSDtoVES(totalPvpValue, activeExchangeRate))}
          </span>
        </Card>
      </div>

      {/* Catalog Table Card */}
      <Card>
        <div className="toolbar inv-toolbar" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <div className="search" style={{ flex: 1, maxWidth: 440 }}>
            <MobileSearchBar
              value={searchTerm}
              onChange={setSearchTerm}
              placeholder="Buscar SKU, nombre, código o ubicación..."
              onScan={() => setScannerTarget('search')}
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <MobileFilterTrigger
              onClick={() => setIsFilterOpen(true)}
              activeCount={selectedBranchFilter !== 'all' ? 1 : 0}
            />
            <button
              type="button"
              className="inv-sync"
              onClick={loadProducts}
              title="Actualizar catálogo de productos"
              style={{
                height: 38,
                padding: '0 12px',
                borderRadius: 8,
                border: '1px solid var(--border)',
                background: '#fff',
                color: '#475569',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              <RefreshCw size={14} className={isLoading ? 'animate-spin' : ''} />
              <span>Sincronizar</span>
            </button>
          </div>
        </div>

        <MobileFilterSheet open={isFilterOpen} onClose={() => setIsFilterOpen(false)}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <MapPin size={15} style={{ color: '#0066f5' }} />
            <select
              className="input"
              style={{ height: 38, fontSize: 12, width: '100%', fontWeight: 600 }}
              value={selectedBranchFilter}
              onChange={(e) => setSelectedBranchFilter(e.target.value)}
            >
              <option value="all">Todas las Sedes / Almacenes</option>
              {branches.map(b => (
                <option key={b.id || b.code} value={b.id || b.code}>
                  {b.code ? `[${b.code}] ` : ''}{b.name}
                </option>
              ))}
            </select>
          </div>
        </MobileFilterSheet>

        <div className="table-wrap">
          <table className="table inv-table">
            <thead>
              <tr>
                <th className="inv-col-more">Foto</th>
                <th className="inv-col-more">SKU</th>
                <th>Producto</th>
                <th className="inv-col-more">Categoría</th>
                <th className="inv-col-more">Sede / Almacén</th>
                <th className="inv-col-more">Vencimiento</th>
                <th className="num inv-col-more">Costo ($)</th>
                <th className="num inv-col-more">Precio ($ / Bs.)</th>
                <th className="inv-col-more">IVA</th>
                <th className="num inv-col-more">Stock</th>
                <th className="inv-col-more" style={{ textAlign: 'center' }}>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {isLoading ? (
                <tr>
                  <td colSpan={11} style={{ textAlign: 'center', padding: '40px 20px', color: '#64748b' }}>
                    <MobileLoadingState label="Cargando productos..." />
                  </td>
                </tr>
              ) : filteredProducts.length === 0 ? (
                <tr>
                  <td colSpan={11} style={{ textAlign: 'center', padding: '40px 20px', color: '#94a3b8' }}>
                    <MobileEmptyState
                      title="No se encontraron productos registrados."
                      description="Usa el botón + para registrar el primero en el catálogo."
                    />
                  </td>
                </tr>
              ) : (
                pagedProducts.map((p) => (
                <tr key={p.sku} onClick={() => openMobileProductSheet(p)}>
                  <td className="inv-col-more">
                    <div
                      style={{
                        width: 34,
                        height: 34,
                        background: '#f1f3f7',
                        borderRadius: 6,
                        border: '1px solid var(--border)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        overflow: 'hidden',
                        fontSize: 10,
                        color: '#9aa0ad'
                      }}
                    >
                      {p.image ? (
                        <img
                          src={getProductThumbnailUrl(p.image, 160)}
                          onError={e => handleProductImageError(e, p.image)}
                          alt={p.name}
                          width={34}
                          height={34}
                          loading="lazy"
                          decoding="async"
                          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                        />
                      ) : (
                        '📦'
                      )}
                    </div>
                  </td>
                  <td className="inv-col-more"><b>{p.sku}</b></td>
                  <td className="inv-col-main">
                    <div style={{ display: 'flex', flexDirection: 'column' }}>
                      <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)' }}>
                        {p.name}
                      </span>
                      {p.barcode && (
                        <span className="muted small inv-product-barcode" style={{ fontSize: 10 }}>
                          Barcode: {p.barcode}
                        </span>
                      )}
                    </div>
                    <ChevronRight size={16} className="inv-row-chevron" />
                  </td>
                  <td className="inv-col-more">{p.category}</td>
                  <td className="inv-col-more">
                    <span
                      style={{
                        background: '#eff6ff',
                        border: '1px solid #bfdbfe',
                        color: '#1d4ed8',
                        padding: '3px 8px',
                        borderRadius: 6,
                        fontSize: 11,
                        fontWeight: 700,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4
                      }}
                    >
                      <MapPin size={11} style={{ color: '#2563eb' }} />
                      {p.branchName || 'Sede Principal'}
                    </span>
                  </td>
                  <td className="inv-col-more">{p.expiry}</td>
                  <td className="num inv-col-more">
                    <span style={{ fontWeight: 600 }}>${p.cost.toFixed(2)}</span>
                  </td>
                  <td className="num inv-col-more">
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
                      <b style={{ color: 'var(--text)' }}>USD {p.price.toFixed(2)}</b>
                      {p.priceWholesale > 0 && (
                        <span className="muted small" style={{ fontSize: 10 }}>Mayor: ${p.priceWholesale.toFixed(2)}</span>
                      )}
                      {p.priceCustom > 0 && (
                        <span className="muted small" style={{ fontSize: 10 }}>Pers.: ${p.priceCustom.toFixed(2)}</span>
                      )}
                      <span className="muted small" style={{ fontSize: 10, color: '#15803D', fontWeight: 600 }}>
                        ≈ {formatVES(convertUSDtoVES(p.price, activeExchangeRate))}
                      </span>
                    </div>
                  </td>
                  <td className="inv-col-more">
                    <Badge tone={p.ivaPercent === 0 ? 'success' : 'brand'}>
                      {p.iva}
                    </Badge>
                  </td>
                  <td className="num inv-col-more" style={{ fontWeight: 700 }}>
                    <span style={{ color: p.stock <= p.minStock ? 'var(--danger)' : 'inherit' }}>
                      {p.stock}
                    </span>
                  </td>
                  <td className="inv-col-more">
                    <div style={{ display: 'flex', gap: 6, justifyContent: 'center', alignItems: 'center' }}>
                      {/* Botones de incremento y deducción rápida de stock removidos por requerimiento */}

                      <button
                        title="Ajuste manual de stock"
                        onClick={() => {
                          setAdjustingProduct(p);
                          setAdjustType('set');
                          setAdjustAmount(p.stock.toString());
                        }}
                        style={{ background: 'transparent', border: 'none', color: '#5f6572', cursor: 'pointer', padding: 4 }}
                      >
                        <SlidersHorizontal size={14} />
                      </button>

                      <button
                        title="Modificar Marca y Categoría"
                        onClick={() => handleOpenBrandCategoryModal(p)}
                        style={{ background: 'transparent', border: 'none', color: '#2563eb', cursor: 'pointer', padding: 4 }}
                      >
                        <FolderPlus size={14} />
                      </button>

                      <button
                        title="Editar Producto"
                        onClick={() => handleEditProductClick(p)}
                        style={{ background: 'transparent', border: 'none', color: '#8b78e8', cursor: 'pointer', padding: 4 }}
                      >
                        <Edit2 size={14} />
                      </button>

                      <button
                        title="Historial de movimientos"
                        onClick={() => handleOpenHistoryModal(p)}
                        style={{ background: 'transparent', border: 'none', color: '#9298a5', cursor: 'pointer', padding: 4 }}
                      >
                        <Clock size={14} />
                      </button>

                      <Button
                        type="button"
                        variant="danger"
                        className="btn-icon danger-subtle"
                        title="Eliminar del catálogo"
                        aria-label={`Eliminar ${p.name} del catálogo`}
                        onClick={() => { setDeleteSku(p.sku); setIsDeleteOpen(true); }}
                      >
                        <Trash2 size={14} />
                      </Button>
                    </div>
                  </td>
                </tr>
              )))
            }
            </tbody>
          </table>
        </div>

        {!isLoading && totalFiltered > 0 && (
          <div className="inv-pagination">
            <span className="inv-pagination-info">
              Mostrando {pageStart}–{pageEnd} de {totalFiltered} productos
            </span>
            {totalPages > 1 && (
              <div className="inv-pagination-controls">
                <button
                  type="button"
                  className="inv-pagination-btn"
                  onClick={() => setCurrentPage(Math.max(1, safePage - 1))}
                  disabled={safePage <= 1}
                  aria-label="Página anterior"
                >
                  Anterior
                </button>
                <span className="inv-pagination-page">
                  Página {safePage} de {totalPages}
                </span>
                <button
                  type="button"
                  className="inv-pagination-btn"
                  onClick={() => setCurrentPage(Math.min(totalPages, safePage + 1))}
                  disabled={safePage >= totalPages}
                  aria-label="Página siguiente"
                >
                  Siguiente
                </button>
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Gestión de Inventario Modal */}
      {isManagementOpen && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(15,23,42,0.5)',
            backdropFilter: 'blur(4px)',
            display: 'grid',
            placeItems: 'center',
            zIndex: 1000,
            padding: 16
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: 480,
              background: '#fff',
              borderRadius: 16,
              border: '1px solid var(--border)',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.1), 0 10px 10px -5px rgba(0,0,0,0.04)',
              padding: 24,
              position: 'relative',
              display: 'flex',
              flexDirection: 'column',
              gap: 20,
              maxHeight: 'calc(100dvh - 32px)',
              overflowY: 'auto'
            }}
          >
            {/* Close button */}
            <button
              onClick={() => {
                setIsManagementOpen(false);
                setSelectedImportFile(null);
              }}
              style={{
                position: 'absolute',
                top: 20,
                right: 20,
                background: 'transparent',
                border: 'none',
                color: '#64748b',
                cursor: 'pointer',
                width: 32,
                height: 32,
                padding: 0,
                borderRadius: 8,
                display: 'grid',
                placeItems: 'center',
                flexShrink: 0
              }}
            >
              <X size={18} />
            </button>

            {/* Modal Header */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: 10,
                  background: '#FFFDEB',
                  border: '1px solid #FFFDEB',
                  display: 'grid',
                  placeItems: 'center',
                  color: '#2D2E32',
                  flexShrink: 0
                }}
              >
                <Database size={20} />
              </div>
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: '#0f172a', letterSpacing: '-0.025em' }}>
                Gestión de Inventario
              </h3>
            </div>

            {/* EXPORTAR INVENTARIO (EXCEL) SECTION */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <label style={{ fontSize: 11, fontWeight: 800, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                Exportar Inventario (Excel)
              </label>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <select
                  value={exportFilterOption}
                  onChange={(e) => setExportFilterOption(e.target.value)}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    height: 40,
                    background: '#fff',
                    border: '1px solid #cbd5e1',
                    borderRadius: 10,
                    padding: '0 12px',
                    fontSize: 13,
                    fontWeight: 700,
                    color: '#0f172a',
                    outline: 'none',
                    cursor: 'pointer'
                  }}
                >
                  <option value="all">Todo el inventario</option>
                  <option value="in_stock">Solo productos con stock</option>
                  <option value="out_of_stock">Solo productos sin stock / agotados</option>
                  {categories.map(c => (
                    <option key={c} value={`cat_${c}`}>Categoría: {c}</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={handleExecuteExportModal}
                  style={{
                    width: 40,
                    height: 40,
                    borderRadius: '50%',
                    background: '#2D2E32',
                    border: 'none',
                    color: '#fff',
                    display: 'grid',
                    placeItems: 'center',
                    cursor: 'pointer',
                    boxShadow: '0 4px 12px rgba(45, 46, 50,0.3)',
                    flexShrink: 0
                  }}
                  title="Exportar archivo Excel"
                >
                  <Download size={16} style={{ color: '#40E0D0' }} />
                </button>
              </div>
            </div>

            {/* Separator */}
            <div style={{ borderTop: '1px solid var(--border)', margin: '4px 0' }} />

            {/* IMPORTAR INVENTARIO (EXCEL / CSV) SECTION */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <label style={{ fontSize: 11, fontWeight: 800, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                Importar Inventario (Excel / CSV)
              </label>

              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <input
                  type="file"
                  ref={modalFileInputRef}
                  style={{ display: 'none' }}
                  accept=".xlsx, .xls, .csv"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) setSelectedImportFile(file);
                  }}
                />
                <button
                  type="button"
                  onClick={() => modalFileInputRef.current?.click()}
                  style={{
                    height: 38,
                    padding: '0 16px',
                    borderRadius: 10,
                    background: '#2D2E32',
                    color: '#fff',
                    border: 'none',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    boxShadow: '0 2px 6px rgba(45, 46, 50,0.25)',
                    flexShrink: 0
                  }}
                >
                  <FileText size={14} style={{ color: '#40E0D0' }} />
                  <span>Seleccionar archivo</span>
                </button>
                <span style={{ fontSize: 12, color: '#64748b', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                  {selectedImportFile ? selectedImportFile.name : 'Sin archivos seleccionados'}
                </span>
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, cursor: 'pointer', fontSize: 12, fontWeight: 700, color: '#0f172a', userSelect: 'none' }}>
                <input
                  type="checkbox"
                  checked={convertBcvBsToUsd}
                  onChange={(e) => setConvertBcvBsToUsd(e.target.checked)}
                  style={{ width: 16, height: 16, accentColor: '#2D2E32', cursor: 'pointer', borderRadius: 4 }}
                />
                <span>Convertir costos/precios de <b>Bs a USD</b> (Tasa BCV: Bs. {activeExchangeRate})</span>
              </label>

              {/* Action row */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
                <button
                  type="button"
                  onClick={handleDownloadTemplate}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: '#2D2E32',
                    fontSize: 12,
                    fontWeight: 700,
                    textDecoration: 'underline',
                    cursor: 'pointer',
                    padding: '6px 0',
                    minHeight: 32,
                    display: 'inline-flex',
                    alignItems: 'center',
                    textAlign: 'left'
                  }}
                >
                  Descargar plantilla Excel
                </button>

                <button
                  type="button"
                  onClick={handleExecuteModalImport}
                  disabled={!selectedImportFile || isSubmittingImport}
                  style={{
                    height: 38,
                    padding: '0 20px',
                    borderRadius: 10,
                    background: '#2D2E32',
                    color: '#fff',
                    border: 'none',
                    fontSize: 12,
                    fontWeight: 800,
                    letterSpacing: '0.05em',
                    cursor: selectedImportFile && !isSubmittingImport ? 'pointer' : 'not-allowed',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    boxShadow: '0 4px 12px rgba(45, 46, 50,0.3)',
                    opacity: selectedImportFile && !isSubmittingImport ? 1 : 0.6
                  }}
                >
                  <Upload size={14} style={{ color: '#40E0D0' }} />
                  <span>{isSubmittingImport ? 'SUBIENDO...' : 'SUBIR'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal de creación y edición de producto */}
      {isNewProductOpen && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0,0,0,0.4)',
            backdropFilter: 'blur(3px)',
            display: 'grid',
            placeItems: 'center',
            zIndex: 1000,
            padding: 16
          }}
        >
          <div
            className="card"
            style={{
              width: '100%',
              maxWidth: 500,
              padding: '24px',
              boxShadow: '0 10px 25px rgba(0,0,0,0.1)',
              background: 'white',
              maxHeight: '95vh',
              overflowY: 'auto'
            }}
          >
            {/* Header with title and X button */}
            <div className="inv-product-modal-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#0a2540' }}>
                {editingSku ? 'Editar producto' : 'Nuevo producto'}
              </h2>
              <button
                type="button"
                onClick={() => {
                  setIsNewProductOpen(false);
                  setEditingSku(null);
                }}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: '#9aa0ad',
                  cursor: 'pointer',
                  width: 32,
                  height: 32,
                  padding: 0,
                  display: 'grid',
                  placeItems: 'center',
                  flexShrink: 0
                }}
              >
                <X size={20} />
              </button>
            </div>

            {/* Form layout precisely matching Image */}
            <form onSubmit={handleSaveProduct} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              
              <div className="product-form-sections">
              <MobileFormSection title="Datos del producto">
              {/* Row 1: Nombre */}
              <div className="field full">
                <label style={{ fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4, display: 'block' }}>
                  Nombre
                </label>
                <input
                  className="input"
                  style={{ height: 38, fontSize: 13 }}
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Nombre de producto"
                  required
                />
              </div>

              {/* Row 2: Código de barras & Categoría */}
              <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className="field">
                  <label style={{ fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4, display: 'block' }}>
                    Código de barras
                  </label>
                  <input
                    className="input"
                    style={{ height: 38, fontSize: 13 }}
                    value={newBarcode}
                    onChange={(e) => setNewBarcode(e.target.value)}
                    placeholder="Código de barras"
                  />
                  <button
                    type="button"
                    className="btn"
                    style={{ marginTop: 6, height: 30, fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 5 }}
                    onClick={() => setScannerTarget('barcode')}
                  >
                    Escanear código
                  </button>
                </div>

                <div className="field">
                  <label style={{ fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4, display: 'block' }}>
                    Categoría
                  </label>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <select
                      className="input"
                      style={{ height: 38, fontSize: 13, flex: 1 }}
                      value={newCategory}
                      onChange={(e) => setNewCategory(e.target.value)}
                    >
                      {categories.map(cat => (
                        <option key={cat} value={cat}>{cat}</option>
                      ))}
                    </select>
                    
                    {/* Permite agregar una categoría para el producto que se está creando. */}
                    <button
                      type="button"
                      onClick={() => setIsAddCategoryOpen(true)}
                      title="Añadir Categoría"
                      style={{
                        height: 38,
                        width: 38,
                        background: '#f1f5f9',
                        border: '1px solid var(--border)',
                        borderRadius: 6,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: '#475569',
                        cursor: 'pointer'
                      }}
                    >
                      <FolderPlus size={16} />
                    </button>
                  </div>
                </div>
              </div>

              {/* Row 3: Marca & Unidad */}
              <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className="field">
                  <label style={{ fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4, display: 'block' }}>
                    Marca
                  </label>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <select
                      className="input"
                      style={{ height: 38, fontSize: 13, flex: 1 }}
                      value={newBrand}
                      onChange={(e) => setNewBrand(e.target.value)}
                    >
                      {brands.map(b => (
                        <option key={b} value={b}>{b}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => setIsAddBrandOpen(true)}
                      title="Añadir Marca"
                      style={{
                        height: 38,
                        width: 38,
                        background: '#f1f5f9',
                        border: '1px solid var(--border)',
                        borderRadius: 6,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: '#475569',
                        cursor: 'pointer'
                      }}
                    >
                      <Plus size={16} />
                    </button>
                  </div>
                </div>

                <div className="field">
                  <label style={{ fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4, display: 'block' }}>
                    Unidad
                  </label>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <select
                      className="input"
                      style={{ height: 38, fontSize: 13, flex: 1 }}
                      value={newUnit}
                      onChange={(e) => setNewUnit(e.target.value)}
                    >
                      {units.map(u => (
                        <option key={u} value={u}>{u}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => setIsAddUnitOpen(true)}
                      title="Registrar Nueva Unidad"
                      style={{
                        height: 38,
                        width: 38,
                        background: '#f1f5f9',
                        border: '1px solid var(--border)',
                        borderRadius: 6,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: '#475569',
                        cursor: 'pointer'
                      }}
                    >
                      <Plus size={16} />
                    </button>
                  </div>
                </div>
              </div>

              </MobileFormSection>
              <MobileFormSection title="Precios e inventario">
              {/* Moneda Base */}
              <div className="field full">
                <label style={{ fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4, display: 'block' }}>
                  Moneda Base del Sistema
                </label>
                <input
                  className="input"
                  style={{ height: 38, fontSize: 13, background: '#f8fafc', fontWeight: 600 }}
                  value="Dólar de los Estados Unidos (USD - $)"
                  disabled
                />
              </div>

              {/* Row 4: Costo & Precio venta */}
              <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className="field">
                  <label style={{ fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4, display: 'block' }}>
                    Costo de compra ($ USD)
                  </label>
                  <input
                    className="input"
                    type="number"
                    step="0.01"
                    style={{ height: 38, fontSize: 13 }}
                    value={newCost}
                    onChange={(e) => setNewCost(e.target.value)}
                    placeholder="0.00"
                  />
                  <span className="muted small" style={{ color: '#15803D', fontSize: 10, marginTop: 3, display: 'block' }}>
                    ≈ {formatVES(convertUSDtoVES(parseFloat(newCost) || 0, activeExchangeRate))}
                  </span>
                </div>

                <div className="field">
                  <label style={{ fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4, display: 'block' }}>
                    Precio de venta ($ USD) *
                  </label>
                  <input
                    className="input"
                    type="number"
                    step="0.01"
                    style={{ height: 38, fontSize: 13, fontWeight: 700 }}
                    value={newPrice}
                    onChange={(e) => setNewPrice(e.target.value)}
                    placeholder="0.00"
                    required
                  />
                  <span className="muted small" style={{ color: '#15803D', fontSize: 10, marginTop: 3, display: 'block', fontWeight: 600 }}>
                    ≈ {formatVES(convertUSDtoVES(parseFloat(newPrice) || 0, activeExchangeRate))}
                  </span>
                </div>
              </div>

              {/* Row 4b: Precio al mayor y precio personalizado */}
              <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className="field">
                  <label style={{ fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4, display: 'block' }}>
                    Precio al Mayor ($ USD)
                  </label>
                  <input
                    className="input"
                    type="number"
                    step="0.01"
                    min="0"
                    style={{ height: 38, fontSize: 13 }}
                    value={newPriceWholesale}
                    onChange={(e) => setNewPriceWholesale(e.target.value)}
                    placeholder="0.00"
                  />
                  <span className="muted small" style={{ color: '#15803D', fontSize: 10, marginTop: 3, display: 'block' }}>
                    ≈ {formatVES(convertUSDtoVES(parseFloat(newPriceWholesale) || 0, activeExchangeRate))}
                  </span>
                </div>

                <div className="field">
                  <label style={{ fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4, display: 'block' }}>
                    Precio Personalizado ($ USD)
                  </label>
                  <input
                    className="input"
                    type="number"
                    step="0.01"
                    min="0"
                    style={{ height: 38, fontSize: 13 }}
                    value={newPriceCustom}
                    onChange={(e) => setNewPriceCustom(e.target.value)}
                    placeholder="0.00"
                  />
                  <span className="muted small" style={{ color: '#15803D', fontSize: 10, marginTop: 3, display: 'block' }}>
                    ≈ {formatVES(convertUSDtoVES(parseFloat(newPriceCustom) || 0, activeExchangeRate))}
                  </span>
                </div>
              </div>

              {/* Row 5: IVA & Stock */}
              <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className="field">
                  <label style={{ fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4, display: 'block' }}>
                    IVA
                  </label>
                  <select
                    className="input"
                    style={{ height: 38, fontSize: 13 }}
                    value={newIva}
                    onChange={(e) => setNewIva(e.target.value)}
                  >
                    <option value="">Sin definir</option>
                    <option value="16">General (16%)</option>
                    <option value="8">Reducido (8%)</option>
                    <option value="0">Exento (0%)</option>
                    {newIva !== '' && !['0', '8', '16'].includes(newIva) && (
                      <option value={newIva}>{newIva}%</option>
                    )}
                  </select>
                </div>

                <div className="field">
                  <label style={{ fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    Stock
                    <button
                      type="button"
                      className="inv-measure-btn"
                      onClick={() => setMeasureTarget('stock')}
                      title="Capturar el stock en kg/g, L/ml o m/mm"
                      disabled={!!editingSku}
                    >
                      {inferMeasureType(newUnit) === 'PESO'
                        ? 'kg/g'
                        : inferMeasureType(newUnit) === 'VOLUMEN'
                          ? 'L/ml'
                          : inferMeasureType(newUnit) === 'LONGITUD'
                            ? 'm/mm'
                            : 'unidades'}
                    </button>
                  </label>
                  <input
                    className="input"
                    type="number"
                    step={isDecimalUnit(newUnit) ? '0.01' : '1'}
                    style={{ height: 38, fontSize: 13 }}
                    value={newStock}
                    onChange={(e) => setNewStock(e.target.value)}
                    placeholder={isDecimalUnit(newUnit) ? '0.00' : '0'}
                    disabled={!!editingSku}
                  />
                </div>
              </div>

              {/* Row 6: Stock mínimo & Estado */}
              <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className="field">
                  <label style={{ fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    Stock mínimo
                    <button
                      type="button"
                      className="inv-measure-btn"
                      onClick={() => setMeasureTarget('minStock')}
                      title="Capturar el stock mínimo en kg/g, L/ml o m/mm"
                    >
                      {inferMeasureType(newUnit) === 'PESO'
                        ? 'kg/g'
                        : inferMeasureType(newUnit) === 'VOLUMEN'
                          ? 'L/ml'
                          : inferMeasureType(newUnit) === 'LONGITUD'
                            ? 'm/mm'
                            : 'unidades'}
                    </button>
                  </label>
                  <input
                    className="input"
                    type="number"
                    step={isDecimalUnit(newUnit) ? '0.01' : '1'}
                    style={{ height: 38, fontSize: 13 }}
                    value={newMinStock}
                    onChange={(e) => setNewMinStock(e.target.value)}
                    placeholder={isDecimalUnit(newUnit) ? '0.00' : '0'}
                  />
                </div>

                <div className="field">
                  <label style={{ fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4, display: 'block' }}>
                    Estado
                  </label>
                  <select
                    className="input"
                    style={{ height: 38, fontSize: 13 }}
                    value={newStatus}
                    onChange={(e) => setNewStatus(e.target.value)}
                  >
                    <option value="Activo">Activo</option>
                    <option value="Inactivo">Inactivo</option>
                  </select>
                </div>
              </div>

              </MobileFormSection>
              <MobileFormSection title="Detalles">
              {/* Row 7: Fecha de vencimiento (Opcional) */}
              <div className="field full">
                <label style={{ fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4, display: 'block' }}>
                  Fecha de vencimiento <span style={{ color: 'var(--muted)', fontWeight: 450 }}>(Opcional)</span>
                </label>
                <input
                  type="date"
                  className="input"
                  style={{ height: 38, fontSize: 13 }}
                  value={newExpiry}
                  onChange={(e) => setNewExpiry(e.target.value)}
                />
                <span className="muted small" style={{ fontSize: 11, display: 'block', marginTop: 4, color: '#64748b' }}>
                  No es obligatorio registrar la fecha de vencimiento. Puedes guardar los cambios sin llenarla.
                </span>
              </div>

              {/* Producto destacado en la tienda */}
              <div className="field full">
                <label style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 32, cursor: 'pointer', fontSize: 12, fontWeight: 600, color: '#334155' }}>
                  <input
                    type="checkbox"
                    checked={newFeatured}
                    onChange={(e) => setNewFeatured(e.target.checked)}
                    style={{ width: 16, height: 16, accentColor: '#2D2E32', cursor: 'pointer', flexShrink: 0 }}
                  />
                  <span>Producto destacado en la tienda</span>
                </label>
                <span className="muted small" style={{ fontSize: 11, display: 'block', marginTop: 4, color: '#64748b' }}>
                  Se muestra con una insignia especial en la tienda pública.
                </span>
              </div>

              {/* Row 8: Sede o Almacén */}
              <div className="field full">
                <label style={{ fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4, display: 'block' }}>
                  Sede o Almacén
                </label>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <select
                    className="input"
                    style={{ height: 38, fontSize: 13, flex: 1, fontWeight: 500 }}
                    value={newBranchId}
                    onChange={(e) => setNewBranchId(e.target.value)}
                  >
                    <option value="">Seleccionar Sede o Almacén...</option>
                    {branches.map(b => (
                      <option key={b.id || b.code} value={isValidUuid(b.id) ? b.id : ''}>
                        {b.code ? `[${b.code}] ` : ''}{b.name} ({b.status || 'Habilitada'})
                      </option>
                    ))}
                  </select>
                </div>
                <span className="muted small" style={{ fontSize: 11, display: 'block', marginTop: 4, color: '#64748b' }}>
                  Asigna este producto a una sucursal física o almacén de inventario.
                </span>
              </div>

              </MobileFormSection>
              <MobileFormSection title="Imagen">
              {/* Row 8: Foto del producto */}
              <div className="field full" style={{ marginTop: 6 }}>
                <label style={{ fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 6, display: 'block' }}>
                  Foto del producto
                </label>
                
                {/* Hidden real file input */}
                <input
                  ref={imageFileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/jpg,image/webp,image/heic,image/heif,.heic,.heif"
                  onChange={handleProductImageUpload}
                  style={{ display: 'none' }}
                />

                <div className="upload-slot" style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                  <div
                    onClick={() => imageFileInputRef.current?.click()}
                    title="Haz clic para seleccionar foto desde tu equipo"
                    style={{
                      width: 64,
                      height: 64,
                      borderRadius: 8,
                      background: '#fafbfc',
                      border: '1px dashed var(--border)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      overflow: 'hidden',
                      cursor: 'pointer',
                      position: 'relative',
                      flexShrink: 0
                    }}
                  >
                    {(imagePreview || imageUrl) ? (
                      <img
                        src={imagePreview || imageUrl || ''}
                        alt="preview"
                        width={64}
                        height={64}
                        decoding="async"
                        style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                      />
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2, color: '#94a3b8' }}>
                        <ImageIcon size={22} />
                        <span style={{ fontSize: 9, fontWeight: 600 }}>Examinar</span>
                      </div>
                    )}
                    {isImageProcessing && (
                      <div style={{ position: 'absolute', inset: 0, background: 'rgba(15,23,42,0.55)', display: 'grid', placeItems: 'center', color: '#fff' }}>
                        <RefreshCw size={18} className="animate-spin" />
                      </div>
                    )}
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <Button
                        type="button"
                        disabled={isImageProcessing || isImageUploading}
                        style={{ background: '#fff', color: '#1e293b', borderColor: '#d1d5db', height: 34, fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 6, width: 'fit-content', fontWeight: 600, opacity: isImageProcessing ? 0.6 : 1 }}
                        onClick={() => imageFileInputRef.current?.click()}
                      >
                        {isImageProcessing
                          ? <><RefreshCw size={13} className="animate-spin" /> Optimizando...</>
                          : <><Upload size={13} /> {(imagePreview || imageUrl) ? 'Cambiar foto' : 'Buscar en el equipo'}</>}
                      </Button>

                      {(imagePreview || imageUrl) && !isImageProcessing && (
                        <button
                          type="button"
                          onClick={() => {
                            resetImageField();
                            showToast('Foto removida. Se aplicará al guardar.');
                          }}
                          style={{
                            height: 34,
                            padding: '0 10px',
                            borderRadius: 6,
                            border: '1px solid #fecaca',
                            background: '#fff',
                            color: '#DC2626',
                            fontSize: 11,
                            fontWeight: 600,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4
                          }}
                        >
                          <Trash2 size={12} /> Quitar
                        </button>
                      )}
                    </div>
                    <span className="muted small" style={{ fontSize: 11, color: '#94a3b8' }}>
                      {pendingImage
                        ? `${formatBytes(pendingImage.bytes)} · ${pendingImage.width}×${pendingImage.height} px · ${pendingImage.mimeType === 'image/webp' ? 'WebP' : 'JPEG'} (se sube al guardar)`
                        : 'JPG, PNG, WEBP o HEIC/HEIF (máx. 5 MB). Se optimiza a WebP de hasta 800 px.'}
                    </span>
                    {isImageUploading && (
                      <span style={{ fontSize: 11, color: '#2563eb', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <RefreshCw size={11} className="animate-spin" /> Subiendo imagen...
                      </span>
                    )}
                  </div>
                </div>
              </div>

              </MobileFormSection>
              </div>

              {/* Row 9: Footer Actions */}
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 18, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
                <button
                  type="button"
                  onClick={() => {
                    setIsNewProductOpen(false);
                    setEditingSku(null);
                    setEditingProductId(null);
                    setImagePreview(null);
                    setPendingImage(null);
                  }}
                  style={{
                    height: 38,
                    padding: '0 20px',
                    borderRadius: 6,
                    border: '1px solid #d1d5db',
                    background: 'white',
                    color: '#475569',
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: 'pointer'
                  }}
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSaving || isImageProcessing}
                  style={{
                    height: 38,
                    padding: '0 20px',
                    borderRadius: 6,
                    border: 'none',
                    background: (isSaving || isImageProcessing) ? '#64748b' : '#0a2540',
                    color: 'white',
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: (isSaving || isImageProcessing) ? 'not-allowed' : 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6
                  }}
                >
                  {isSaving ? (
                    <>
                      <RefreshCw size={14} className="animate-spin" />
                      <span>{isImageUploading ? 'Subiendo imagen...' : 'Guardando...'}</span>
                    </>
                  ) : isImageProcessing ? (
                    <>
                      <RefreshCw size={14} className="animate-spin" />
                      <span>Optimizando imagen...</span>
                    </>
                  ) : (
                    <span>{editingSku ? 'Actualizar Producto' : 'Guardar Producto'}</span>
                  )}
                </button>
              </div>

            </form>
          </div>
        </div>
      )}

      {/* MODAL: Inline Category Adder */}
      {isAddCategoryOpen && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0,0,0,0.5)',
            display: 'grid',
            placeItems: 'center',
            zIndex: 1100,
            padding: 16
          }}
        >
          <div className="card" style={{ width: '100%', maxWidth: 360, padding: 20 }}>
            <h3 style={{ margin: '0 0 10px', fontSize: 14, fontWeight: 700 }}>Añadir Nueva Categoría</h3>
            <form onSubmit={handleAddCategory} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <input
                className="input"
                placeholder="Nombre de la categoría"
                value={newCategoryInput}
                onChange={(e) => setNewCategoryInput(e.target.value)}
                required
                autoFocus
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 4 }}>
                <Button
                  type="button"
                  style={{ background: '#fff', color: '#5f6572', borderColor: '#d1d5db', fontSize: 12 }}
                  onClick={() => setIsAddCategoryOpen(false)}
                >
                  Cancelar
                </Button>
                <Button type="submit" variant="primary" style={{ fontSize: 12 }}>
                  Añadir
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: Inline Brand Adder */}
      {isAddBrandOpen && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0,0,0,0.5)',
            display: 'grid',
            placeItems: 'center',
            zIndex: 1100,
            padding: 16
          }}
        >
          <div className="card" style={{ width: '100%', maxWidth: 360, padding: 20 }}>
            <h3 style={{ margin: '0 0 10px', fontSize: 14, fontWeight: 700 }}>Añadir Nueva Marca</h3>
            <form onSubmit={handleAddBrand} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <input
                className="input"
                placeholder="Nombre de la marca"
                value={newBrandInput}
                onChange={(e) => setNewBrandInput(e.target.value)}
                required
                autoFocus
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 4 }}>
                <Button
                  type="button"
                  style={{ background: '#fff', color: '#5f6572', borderColor: '#d1d5db', fontSize: 12 }}
                  onClick={() => setIsAddBrandOpen(false)}
                >
                  Cancelar
                </Button>
                <Button type="submit" variant="primary" style={{ fontSize: 12 }}>
                  Añadir
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: Historial de Movimientos (Kárdex) */}
      {historyModalProduct && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0,0,0,0.4)',
            backdropFilter: 'blur(3px)',
            display: 'grid',
            placeItems: 'center',
            zIndex: 1000,
            padding: 16
          }}
        >
          <div className="card" style={{ width: '100%', maxWidth: 650, padding: 24, boxShadow: '0 10px 25px rgba(0,0,0,0.1)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 16 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>
                  Historial de Movimientos (Kárdex)
                </h3>
                <span className="muted small" style={{ display: 'block', marginTop: 4 }}>
                  {historyModalProduct.name} (SKU: <b>{historyModalProduct.sku}</b>) | Stock Actual: <b>{historyModalProduct.stock}</b>
                </span>
              </div>
              <button
                onClick={() => setHistoryModalProduct(null)}
                style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: '#64748b' }}
              >
                <X size={18} />
              </button>
            </div>

            {isLoadingMovements ? (
              <div style={{ padding: 30, textAlign: 'center', color: '#64748b' }}>Cargando movimientos...</div>
            ) : productMovements.length === 0 ? (
              <div style={{ padding: 30, textAlign: 'center', color: '#64748b' }}>
                No hay movimientos registrados para este producto.<br/>
                <span className="small muted">Stock actual contabilizado: {historyModalProduct.stock} unidades.</span>
              </div>
            ) : (
              <>
                {/* Desktop: tabla completa */}
                <div className="inv-history-desktop table-wrap" style={{ maxHeight: 350, overflowY: 'auto' }}>
                  <table className="table" style={{ fontSize: '12px' }}>
                    <thead>
                      <tr>
                        <th>Fecha</th>
                        <th>Tipo</th>
                        <th>Documento</th>
                        <th>Entrada / Salida</th>
                        <th className="num">Cantidad</th>
                      </tr>
                    </thead>
                    <tbody>
                      {productMovements.map((m, idx) => {
                        const isEntry = Number(m.quantity) > 0 || m.movement_type === 'COMPRA' || m.movement_type === 'ENTRADA';
                        return (
                          <tr key={idx}>
                            <td className="muted">{m.created_at ? new Date(m.created_at).toLocaleString() : '—'}</td>
                            <td>
                              <Badge tone={isEntry ? 'success' : 'danger'}>
                                {m.movement_type || (isEntry ? 'ENTRADA' : 'SALIDA')}
                              </Badge>
                            </td>
                            <td className="font-bold">{m.doc_number || m.doc_type || '—'}</td>
                            <td>{isEntry ? 'Entrada' : 'Salida'}</td>
                            <td className="num font-bold" style={{ color: isEntry ? '#15803D' : '#dc2626' }}>
                              {isEntry ? `+${m.quantity}` : m.quantity}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {/* Móvil: una línea por movimiento, sin scroll horizontal */}
                <div className="inv-history-mobile" style={{ maxHeight: 350, overflowY: 'auto' }}>
                  <div className="inv-hist-header">
                    <span>Fecha</span>
                    <span>Tipo</span>
                    <span>Doc</span>
                    <span>E/S</span>
                    <span>Cant.</span>
                  </div>
                  {productMovements.map((m, idx) => {
                    const isEntry = Number(m.quantity) > 0 || m.movement_type === 'COMPRA' || m.movement_type === 'ENTRADA';
                    return (
                      <div key={idx} className="inv-hist-row">
                        <span className="inv-hist-date">{m.created_at ? new Date(m.created_at).toLocaleDateString() : '—'}</span>
                        <span className={`inv-hist-badge ${isEntry ? 'in' : 'out'}`}>{m.movement_type || (isEntry ? 'ENTRADA' : 'SALIDA')}</span>
                        <span className="inv-hist-doc">{m.doc_number || m.doc_type || '—'}</span>
                        <span className="inv-hist-io">{isEntry ? 'Entrada' : 'Salida'}</span>
                        <span className={`inv-hist-qty ${isEntry ? 'in' : 'out'}`}>{isEntry ? `+${m.quantity}` : m.quantity}</span>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 18, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
              <Button
                variant="primary"
                onClick={() => setHistoryModalProduct(null)}
              >
                Cerrar
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: Modificar Marca y Categoría */}
      {brandCategoryModalProduct && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0,0,0,0.4)',
            backdropFilter: 'blur(3px)',
            display: 'grid',
            placeItems: 'center',
            zIndex: 1000,
            padding: 16
          }}
        >
          <div className="card" style={{ width: '100%', maxWidth: 400, padding: 24, boxShadow: '0 10px 25px rgba(0,0,0,0.1)' }}>
            <div style={{ marginBottom: 18 }}>
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>
                Modificar Marca y Categoría
              </h3>
              <span className="muted small" style={{ display: 'block', marginTop: 4 }}>
                Producto: <b>{brandCategoryModalProduct.name}</b> ({brandCategoryModalProduct.sku})
              </span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="field">
                <label style={{ fontSize: 12, fontWeight: 600 }}>Categoría</label>
                <select
                  className="input"
                  value={modalCategory}
                  onChange={(e) => setModalCategory(e.target.value)}
                >
                  {categories.map(c => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label style={{ fontSize: 12, fontWeight: 600 }}>Marca</label>
                <select
                  className="input"
                  value={modalBrand}
                  onChange={(e) => setModalBrand(e.target.value)}
                >
                  {brands.map(b => (
                    <option key={b} value={b}>{b}</option>
                  ))}
                </select>
              </div>

              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 10 }}>
                <Button
                  style={{ background: '#fff', color: '#5f6572', borderColor: '#d1d5db' }}
                  onClick={() => setBrandCategoryModalProduct(null)}
                >
                  Cancelar
                </Button>
                <Button variant="primary" onClick={handleSaveBrandCategory} disabled={isSaving}>
                  {isSaving ? 'Guardando...' : 'Guardar Cambios'}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: Inline Unit Adder */}
      {isAddUnitOpen && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0,0,0,0.5)',
            display: 'grid',
            placeItems: 'center',
            zIndex: 1100,
            padding: 16
          }}
        >
          <div className="card" style={{ width: '100%', maxWidth: 360, padding: 20 }}>
            <h3 style={{ margin: '0 0 10px', fontSize: 14, fontWeight: 700 }}>Registrar Nueva Unidad</h3>
            <form onSubmit={handleAddUnit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <input
                className="input"
                placeholder="Ej. Kilogramo, Botella, Pack..."
                value={newUnitInput}
                onChange={(e) => setNewUnitInput(e.target.value)}
                required
                autoFocus
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 4 }}>
                <Button
                  type="button"
                  style={{ background: '#fff', color: '#5f6572', borderColor: '#d1d5db', fontSize: 12 }}
                  onClick={() => setIsAddUnitOpen(false)}
                >
                  Cancelar
                </Button>
                <Button type="submit" variant="primary" style={{ fontSize: 12 }}>
                  Registrar
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: Ajustar Stock (Rápido) */}
      {adjustingProduct && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0,0,0,0.4)',
            backdropFilter: 'blur(3px)',
            display: 'grid',
            placeItems: 'center',
            zIndex: 1000,
            padding: 16
          }}
        >
          <div className="card" style={{ width: '100%', maxWidth: 400, padding: 24, boxShadow: '0 10px 25px rgba(0,0,0,0.1)' }}>
            <div style={{ marginBottom: 18 }}>
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>
                Ajustar Existencia: {adjustingProduct.sku}
              </h3>
              <span className="muted small" style={{ display: 'block', marginTop: 4 }}>
                {adjustingProduct.name} (Stock actual: <b>{adjustingProduct.stock}</b>)
              </span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="field">
                <label>Tipo de Ajuste</label>
                <div style={{ display: 'flex', gap: 6, background: '#f0f1f4', padding: 4, borderRadius: 8 }}>
                  <button
                    onClick={() => setAdjustType('add')}
                    className={`config-tab-btn ${adjustType === 'add' ? 'active' : ''}`}
                    style={{ flex: 1, fontSize: 11, padding: '6px' }}
                  >
                    Aumentar
                  </button>
                  <button
                    onClick={() => setAdjustType('deduct')}
                    className={`config-tab-btn ${adjustType === 'deduct' ? 'active' : ''}`}
                    style={{ flex: 1, fontSize: 11, padding: '6px' }}
                  >
                    Deducir
                  </button>
                  <button
                    onClick={() => setAdjustType('set')}
                    className={`config-tab-btn ${adjustType === 'set' ? 'active' : ''}`}
                    style={{ flex: 1, fontSize: 11, padding: '6px' }}
                  >
                    Establecer
                  </button>
                </div>
              </div>

              <div className="field">
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  Cantidad de Ajuste
                  <button
                    type="button"
                    className="inv-measure-btn"
                    onClick={() => setMeasureTarget('adjust')}
                    title="Capturar la cantidad en kg/g, L/ml o m/mm"
                  >
                    {inferMeasureType(adjustingProduct.unit) === 'PESO'
                      ? 'kg/g'
                      : inferMeasureType(adjustingProduct.unit) === 'VOLUMEN'
                        ? 'L/ml'
                        : inferMeasureType(adjustingProduct.unit) === 'LONGITUD'
                          ? 'm/mm'
                          : 'unidades'}
                  </button>
                </label>
                <input
                  type="number"
                  className="input"
                  step={isDecimalUnit(adjustingProduct.unit) ? '0.01' : '1'}
                  value={adjustAmount}
                  onChange={(e) => setAdjustAmount(e.target.value)}
                />
              </div>

              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 10 }}>
                <Button
                  style={{ background: '#fff', color: '#5f6572', borderColor: '#d1d5db' }}
                  onClick={() => setAdjustingProduct(null)}
                >
                  Cancelar
                </Button>
                <Button variant="primary" onClick={handleSaveAdjustment}>
                  Aplicar Ajuste
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Pantalla de captura de cantidades fraccionadas (kg/g · L/ml · m/mm) */}
      {measureModal && (
        <QuantityModal
          isOpen
          variant="amount"
          title={measureModal.title}
          productName={measureModal.productName}
          sku={measureModal.sku}
          measureType={measureModal.type}
          initialBase={measureModal.initialBase}
          allowZero
          onClose={() => setMeasureTarget(null)}
          onConfirm={(base) => {
            measureModal.apply(base);
            setMeasureTarget(null);
          }}
        />
      )}

      {/* Menú rápido del producto (solo móvil): acciones esenciales */}
      {mobileSheetProduct && (
        <div
          className="inv-sheet-backdrop"
          onClick={() => setMobileSheetProduct(null)}
          role="presentation"
        >
          <div
            className="inv-sheet"
            role="dialog"
            aria-label={`Acciones de ${mobileSheetProduct.name}`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="inv-sheet-handle" />
            <div className="inv-sheet-head">
              <div>
                <div className="inv-sheet-name">{mobileSheetProduct.name}</div>
                <div className="inv-sheet-meta">
                  Stock: <b>{mobileSheetProduct.stock}</b>
                </div>
              </div>
              <button
                type="button"
                className="inv-sheet-close"
                aria-label="Cerrar"
                onClick={() => setMobileSheetProduct(null)}
              >
                <X size={16} />
              </button>
            </div>

            <div className="inv-sheet-actions">
              <button
                type="button"
                onClick={() => {
                  const p = mobileSheetProduct;
                  setAdjustingProduct(p);
                  setAdjustType('set');
                  setAdjustAmount(p.stock.toString());
                  setMobileSheetProduct(null);
                }}
                style={{ background: '#111827', color: '#fff', border: 'none' }}
              >
                <SlidersHorizontal size={16} /> Ajustar stock
              </button>
              <button
                type="button"
                onClick={() => {
                  const p = mobileSheetProduct;
                  setMobileSheetProduct(null);
                  handleOpenHistoryModal(p);
                }}
              >
                <Clock size={16} /> Ver historial
              </button>
              <button
                type="button"
                onClick={() => {
                  const p = mobileSheetProduct;
                  setMobileSheetProduct(null);
                  handleEditProductClick(p);
                }}
              >
                <Edit2 size={16} /> Editar
              </button>
            </div>
          </div>
        </div>
      )}

      <FloatingActionButton onClick={handleOpenNewProduct} label="Nuevo producto" />

      <ConfirmationDialog
        open={isDeleteOpen}
        title="Eliminar producto"
        message={`¿Eliminar el producto ${deleteSku} del catálogo? Esta acción no se puede deshacer.`}
        confirmLabel="Eliminar"
        danger
        onConfirm={() => deleteSku && handleDeleteProduct(deleteSku)}
        onCancel={() => { setIsDeleteOpen(false); setDeleteSku(null); }}
      />

      <BarcodeScanner
        open={scannerTarget !== null}
        onClose={() => setScannerTarget(null)}
        onDetected={handleScannedCode}
        title={scannerTarget === 'barcode' ? 'Escanear código de barras' : 'Buscar por código'}
        hint="Apunta al código de barras del producto."
      />

    </div>
  );
}
