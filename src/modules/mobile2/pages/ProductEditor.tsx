import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Camera, ImagePlus, Package, Trash2 } from 'lucide-react';
import { getActiveExchangeRate } from '../../../lib/currency';
import { inferMeasureType } from '../../../lib/inventory/measure';
import {
  PRODUCT_IMAGE_MAX_INPUT_BYTES,
  compressProductImage,
  formatBytes,
  normalizeProductImageMime,
  productImageMimeFromName,
  type CompressedProductImage
} from '../../../lib/imageCompression';
import {
  createProductInSupabase,
  deleteProductImage,
  fetchBranchesFromSupabase,
  updateProductInSupabase,
  uploadProductImage,
  type DbBranch,
  type DbProduct
} from '../../../lib/supabase/db';
import type { M2Product } from '../data';
import { M2Toast, formatBs, formatUsd, useToast } from '../ui';
import { BarcodeScanner } from '../../../components/scanner/BarcodeScanner';

type EditorTab = 'product' | 'stock';

interface Mobile2ProductEditorProps {
  /** Producto a editar; null cuando se registra uno nuevo. */
  product: M2Product | null;
  /** Catálogo actual, para sugerencias de categorías/marcas y el próximo SKU. */
  products: M2Product[];
  onClose: () => void;
  /** Se llama después de guardar para recargar la mercancía. */
  onSaved: () => void | Promise<void>;
}

const UNIT_OPTIONS = [
  'Unidad',
  'Kilogramo',
  'Litro',
  'Metro',
  'Caja',
  'Paquete',
  'Docena',
  'Bolsa',
  'Botella',
  'Lata'
];

const IVA_OPTIONS: Array<{ value: string; label: string; percent: number | null }> = [
  { value: '', label: 'Sin definir', percent: null },
  { value: '16', label: 'General (16%)', percent: 16 },
  { value: '8', label: 'Reducido (8%)', percent: 8 },
  { value: '0', label: 'Exento (0%)', percent: 0 }
];

const parseAmount = (text: string): number => {
  const parsed = parseFloat(String(text || '').replace(',', '.'));
  return Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : 0;
};

const newUuid = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
      });

/**
 * Alta y edición de mercancía en Móvil 2: pantalla completa con dos pestañas
 * (Producto y Stock) y el botón de guardar fijo abajo. Reutiliza los mismos
 * endpoints del inventario de escritorio.
 */
export function Mobile2ProductEditor({ product, products, onClose, onSaved }: Mobile2ProductEditorProps) {
  const rate = getActiveExchangeRate();
  const { message, show } = useToast();
  const isEditing = Boolean(product);

  const [tab, setTab] = useState<EditorTab>('product');

  const [name, setName] = useState(product?.name || '');
  const [barcode, setBarcode] = useState(product?.barcode || '');
  const [category, setCategory] = useState(product?.category || 'General');
  const [brand, setBrand] = useState(product?.brand || 'Genérica');
  const [unit, setUnit] = useState(product?.unit || 'Unidad');
  const [cost, setCost] = useState(String(product?.costUsd ?? 0));
  const [price, setPrice] = useState(String(product?.priceUsd ?? 0));
  const [wholesale, setWholesale] = useState(String(product?.priceWholesaleUsd ?? 0));
  const [custom, setCustom] = useState(String(product?.priceCustomUsd ?? 0));
  const [iva, setIva] = useState(
    product ? (product.ivaPercent === null || product.ivaPercent === undefined ? '' : String(product.ivaPercent)) : '16'
  );
  const [status, setStatus] = useState(product?.status || 'Activo');
  const [branchId, setBranchId] = useState(product?.branchId || '');

  const [stock, setStock] = useState(String(product?.stock ?? 0));
  const [minStock, setMinStock] = useState(String(product?.minStock ?? 0));
  const [expiry, setExpiry] = useState((product?.expiryDate || '').slice(0, 10));

  const [branches, setBranches] = useState<DbBranch[]>([]);
  const [imageUrl, setImageUrl] = useState<string | null>(product?.imageUrl || null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [pendingImage, setPendingImage] = useState<CompressedProductImage | null>(null);
  const [isImageProcessing, setIsImageProcessing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const captureInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    fetchBranchesFromSupabase()
      .then((rows) => {
        if (!active) return;
        const list = (rows || []).filter((row) => row?.id);
        setBranches(list);
        setBranchId((prev) => prev || list.find((row) => row.id)?.id || '');
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const categoryOptions = Array.from(
    new Set([...(products || []).map((p) => p.category).filter(Boolean), 'General', 'Víveres', 'Bebidas', 'Limpieza'])
  ).sort((a, b) => a.localeCompare(b, 'es'));

  const brandOptions = Array.from(
    new Set([...(products || []).map((p) => p.brand || '').filter(Boolean), 'Genérica'])
  ).sort((a, b) => a.localeCompare(b, 'es'));

  const unitOptions = Array.from(new Set([...(products || []).map((p) => p.unit).filter(Boolean), ...UNIT_OPTIONS]));

  const nextSku = () => {
    const prefix =
      (category || 'PRO')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9]/g, '')
        .slice(0, 3)
        .toUpperCase() || 'PRO';
    const used = new Set((products || []).map((p) => p.sku));
    let number = 1;
    while (used.has(`${prefix}-${String(number).padStart(4, '0')}`)) number += 1;
    return `${prefix}-${String(number).padStart(4, '0')}`;
  };

  const stockNumber = parseAmount(stock);
  const minStockNumber = parseAmount(minStock);
  const availability =
    stockNumber <= 0
      ? { label: 'Agotado', tone: 'bad', hint: 'Sin existencia disponible.' }
      : stockNumber <= minStockNumber
        ? { label: 'Reponer', tone: 'warn', hint: 'La existencia está en el mínimo o por debajo.' }
        : { label: 'Disponible', tone: 'ok', hint: 'Existencia por encima del mínimo.' };

  const allowsDecimal = inferMeasureType(unit) !== 'UNIDAD';
  const customBs = Math.round(parseAmount(custom) * rate * 100) / 100;

  const handleImageChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const mime = normalizeProductImageMime(file.type) || productImageMimeFromName(file.name);
    if (!mime) {
      show('Formato no válido. Usa JPG, PNG, WEBP o HEIC/HEIF.');
      event.target.value = '';
      return;
    }
    if (file.size > PRODUCT_IMAGE_MAX_INPUT_BYTES) {
      show(`La imagen pesa ${formatBytes(file.size)}; el máximo es 5 MB.`);
      event.target.value = '';
      return;
    }
    setIsImageProcessing(true);
    try {
      const compressed = await compressProductImage(file);
      setPendingImage(compressed);
      setImagePreview(compressed.dataUrl);
      show(`Foto optimizada a ${formatBytes(compressed.bytes)}.`);
    } catch (err: any) {
      setPendingImage(null);
      setImagePreview(null);
      show(err?.message || 'No se pudo procesar la imagen.');
    } finally {
      setIsImageProcessing(false);
      event.target.value = '';
    }
  };

  const removeImage = () => {
    setPendingImage(null);
    setImagePreview(null);
    setImageUrl(null);
    if (imageInputRef.current) imageInputRef.current.value = '';
    if (captureInputRef.current) captureInputRef.current.value = '';
  };

  const handleSave = async () => {
    if (isImageProcessing || isSaving) return;
    if (!name.trim()) {
      setTab('product');
      show('Escribe el nombre del producto.');
      return;
    }
    if (!(parseAmount(price) > 0)) {
      setTab('product');
      show('El precio de venta debe ser mayor que cero.');
      return;
    }

    setIsSaving(true);
    const sku = product?.sku || nextSku();
    const targetProductId = product?.id || (pendingImage ? newUuid() : undefined);

    let finalImageUrl: string | null = imageUrl;
    let uploadedImageUrl: string | null = null;
    if (pendingImage && targetProductId) {
      const upload = await uploadProductImage({
        productId: targetProductId,
        dataUrl: pendingImage.dataUrl,
        mimeType: pendingImage.mimeType
      });
      if (upload.success && upload.url) {
        finalImageUrl = upload.url;
        uploadedImageUrl = upload.url;
      } else {
        show(`No se pudo subir la foto: ${upload.error || 'error de red'}. Se conserva la anterior.`);
      }
    }

    const ivaOption = IVA_OPTIONS.find((option) => option.value === iva);
    const payload: DbProduct = {
      sku,
      name: name.trim(),
      barcode: barcode.trim() || undefined,
      category: category.trim() || 'General',
      brand: brand.trim() || 'Genérica',
      branch_id: branchId || undefined,
      unit: unit || 'Unidad',
      cost_usd: parseAmount(cost),
      price_usd: parseAmount(price),
      price_wholesale_usd: parseAmount(wholesale),
      price_custom_usd: parseAmount(custom),
      stock: allowsDecimal ? parseAmount(stock) : Math.round(stockNumber),
      min_stock: allowsDecimal ? parseAmount(minStock) : Math.round(minStockNumber),
      status: status || 'Activo',
      image_url: finalImageUrl as any,
      iva_percent: ivaOption ? ivaOption.percent : null,
      expiry_date: expiry.trim() || null
    };
    if (!isEditing && targetProductId) payload.id = targetProductId;

    const result = isEditing
      ? await updateProductInSupabase(sku, payload)
      : await createProductInSupabase(payload);

    if (result.success) {
      await onSaved();
      onClose();
    } else {
      if (uploadedImageUrl) await deleteProductImage(uploadedImageUrl);
      show((result as { error?: string }).error || 'No se pudo guardar el producto.');
      setIsSaving(false);
    }
  };

  const previewSrc = imagePreview || imageUrl;

  return (
    <div className="m2-editor" role="dialog" aria-modal="true" aria-label={isEditing ? 'Editar producto' : 'Registrar producto'}>
      <header className="m2-editor__head">
        <button type="button" className="m2-editor__back" onClick={onClose} aria-label="Volver">
          <ArrowLeft size={22} strokeWidth={2.5} />
        </button>
        <h1 className="m2-editor__title">{isEditing ? 'Editar producto' : 'Registrar producto'}</h1>
        <span className="m2-editor__sku">{isEditing ? product?.sku : 'Nuevo'}</span>
      </header>

      <div className="m2-tabs m2-tabs--2 m2-editor__tabs" role="tablist" aria-label="Secciones del producto">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'product'}
          className={`m2-tab${tab === 'product' ? ' is-active' : ''}`}
          onClick={() => setTab('product')}
        >
          Producto
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'stock'}
          className={`m2-tab${tab === 'stock' ? ' is-active' : ''}`}
          onClick={() => setTab('stock')}
        >
          Stock
        </button>
      </div>

      <div className="m2-editor__body">
        {tab === 'product' ? (
          <>
            <div className="m2-card m2-editor__photo">
              <div className="m2-editor__photo-box">
                {previewSrc ? (
                  <img src={previewSrc} alt="Foto del producto" />
                ) : (
                  <span className="m2-editor__photo-empty">
                    <Package size={34} strokeWidth={1.6} aria-hidden="true" />
                    Sin foto
                  </span>
                )}
              </div>
              <div className="m2-editor__photo-actions">
                <button
                  type="button"
                  className="m2-btn m2-btn--quiet"
                  onClick={() => imageInputRef.current?.click()}
                  disabled={isImageProcessing}
                >
                  <ImagePlus size={17} strokeWidth={2.4} aria-hidden="true" />
                  {previewSrc ? 'Cambiar foto' : 'Cargar foto'}
                </button>
                <button
                  type="button"
                  className="m2-btn m2-btn--quiet"
                  onClick={() => captureInputRef.current?.click()}
                  disabled={isImageProcessing}
                >
                  <Camera size={17} strokeWidth={2.4} aria-hidden="true" />
                  {isImageProcessing ? 'Optimizando…' : 'Tomar foto'}
                </button>
                {previewSrc ? (
                  <button type="button" className="m2-btn m2-btn--quiet" onClick={removeImage} aria-label="Quitar foto">
                    <Trash2 size={17} strokeWidth={2.4} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
              <p className="m2-meta">JPG, PNG, WEBP o HEIC · se optimiza a WebP de hasta 800 px.</p>
              <input
                ref={imageInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                onChange={handleImageChange}
                hidden
              />
              <input
                ref={captureInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handleImageChange}
                hidden
              />
            </div>

            <div className="m2-card m2-stack">
              <label className="m2-field">
                <span className="m2-field__label">Nombre</span>
                <input className="m2-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ej. Harina de maíz 1 kg" />
              </label>

              <label className="m2-field">
                <span className="m2-field__label">Código de barras</span>
                <div className="m2-scan-field">
                  <input
                    className="m2-input"
                    inputMode="numeric"
                    value={barcode}
                    onChange={(e) => setBarcode(e.target.value)}
                    placeholder="Ej. 7591234567890"
                  />
                  <button
                    type="button"
                    className="m2-scan-field__btn"
                    onClick={() => setIsScannerOpen(true)}
                    aria-label="Escanear código"
                    title="Escanear código"
                  >
                    <Camera size={20} strokeWidth={2.2} />
                  </button>
                </div>
              </label>

              <div className="m2-grid-2">
                <label className="m2-field">
                  <span className="m2-field__label">Categoría</span>
                  <input
                    className="m2-input"
                    list="m2-editor-categories"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    placeholder="General"
                  />
                  <datalist id="m2-editor-categories">
                    {categoryOptions.map((option) => (
                      <option key={option} value={option} />
                    ))}
                  </datalist>
                </label>
                <label className="m2-field">
                  <span className="m2-field__label">Marca</span>
                  <input
                    className="m2-input"
                    list="m2-editor-brands"
                    value={brand}
                    onChange={(e) => setBrand(e.target.value)}
                    placeholder="Genérica"
                  />
                  <datalist id="m2-editor-brands">
                    {brandOptions.map((option) => (
                      <option key={option} value={option} />
                    ))}
                  </datalist>
                </label>
              </div>

              <div className="m2-grid-2">
                <label className="m2-field">
                  <span className="m2-field__label">Unidad</span>
                  <select className="m2-select" value={unit} onChange={(e) => setUnit(e.target.value)}>
                    {unitOptions.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="m2-field">
                  <span className="m2-field__label">Moneda base</span>
                  <input className="m2-input" value="USD · Dólar" readOnly aria-readonly="true" />
                </label>
              </div>
              <p className="m2-meta">
                Los precios se guardan en dólares. Los bolívares se calculan con la tasa activa ({formatBs(rate)} por
                USD).
              </p>
            </div>

            <div className="m2-card m2-stack">
              <div className="m2-grid-2">
                <label className="m2-field">
                  <span className="m2-field__label">Costo de compra</span>
                  <input className="m2-input" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="0,00" />
                </label>
                <label className="m2-field">
                  <span className="m2-field__label">Precio de venta</span>
                  <input className="m2-input" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="0,00" />
                </label>
              </div>

              <div className="m2-grid-2">
                <label className="m2-field">
                  <span className="m2-field__label">Precio al mayor</span>
                  <input className="m2-input" inputMode="decimal" value={wholesale} onChange={(e) => setWholesale(e.target.value)} placeholder="0,00" />
                </label>
                <label className="m2-field">
                  <span className="m2-field__label">Precio personalizado</span>
                  <input className="m2-input" inputMode="decimal" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="0,00" />
                  <span className="m2-meta">Equivale a {formatBs(customBs)}</span>
                </label>
              </div>

              <div className="m2-grid-2">
                <label className="m2-field">
                  <span className="m2-field__label">IVA</span>
                  <select className="m2-select" value={iva} onChange={(e) => setIva(e.target.value)}>
                    {IVA_OPTIONS.map((option) => (
                      <option key={option.value || 'none'} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="m2-field">
                  <span className="m2-field__label">Estado</span>
                  <select className="m2-select" value={status} onChange={(e) => setStatus(e.target.value)}>
                    <option value="Activo">Activo</option>
                    <option value="Inactivo">Inactivo</option>
                  </select>
                </label>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="m2-card m2-stack">
              <div className="m2-editor__availability">
                <span className={`m2-dot m2-dot--${availability.tone}`} aria-hidden="true" />
                <strong>{availability.label}</strong>
                <span className="m2-meta">{availability.hint}</span>
              </div>

              <div className="m2-grid-2">
                <label className="m2-field">
                  <span className="m2-field__label">Stock</span>
                  <input className="m2-input" inputMode="decimal" value={stock} onChange={(e) => setStock(e.target.value)} placeholder="0" />
                  <span className="m2-meta">
                    {allowsDecimal ? `Admite decimales (${unit.toLowerCase()}).` : 'En unidades.'}
                  </span>
                </label>
                <label className="m2-field">
                  <span className="m2-field__label">Stock mínimo</span>
                  <input className="m2-input" inputMode="decimal" value={minStock} onChange={(e) => setMinStock(e.target.value)} placeholder="0" />
                </label>
              </div>

              <label className="m2-field">
                <span className="m2-field__label">Fecha de vencimiento</span>
                <input className="m2-input" type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
                <span className="m2-meta">Opcional.</span>
              </label>

              <div className="m2-editor__summary">
                <div className="m2-inline">
                  <span className="m2-meta">Existencia</span>
                  <span className="m2-amount m2-amount--sm">{stockNumber} {allowsDecimal ? 'kg/L/m' : 'und'}</span>
                </div>
                <div className="m2-inline">
                  <span className="m2-meta">Valor a precio de venta</span>
                  <span className="m2-amount m2-amount--sm">{formatUsd(Math.round(stockNumber * parseAmount(price) * 100) / 100)}</span>
                </div>
                <div className="m2-inline">
                  <span className="m2-meta">Valor a costo</span>
                  <span className="m2-amount m2-amount--sm">{formatUsd(Math.round(stockNumber * parseAmount(cost) * 100) / 100)}</span>
                </div>
              </div>
            </div>

            <div className="m2-card m2-stack">
              <label className="m2-field">
                <span className="m2-field__label">Sede o almacén del stock</span>
                <select className="m2-select" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                  <option value="">Sin sede asignada</option>
                  {branches.map((branch) => (
                    <option key={branch.id} value={branch.id}>
                      {branch.name}
                    </option>
                  ))}
                </select>
                <span className="m2-meta">La existencia se registra en la sede elegida.</span>
              </label>

              {!isEditing ? (
                <div className="m2-editor__hint">
                  <Package size={18} strokeWidth={2.2} aria-hidden="true" />
                  <span>La mercancía nueva entra con esta existencia inicial.</span>
                </div>
              ) : null}
            </div>
          </>
        )}
      </div>

      <footer className="m2-editor__footer">
        <button
          type="button"
          className="m2-btn m2-btn--primary m2-btn--block"
          onClick={handleSave}
          disabled={isSaving || isImageProcessing}
        >
          {isSaving ? 'Guardando…' : isEditing ? 'Actualizar producto' : 'Guardar producto'}
        </button>
      </footer>

      <BarcodeScanner
        open={isScannerOpen}
        onClose={() => setIsScannerOpen(false)}
        onDetected={(code) => setBarcode(code.value)}
        title="Escanear código de barras"
        variant="m2"
      />

      <M2Toast message={message} />
    </div>
  );
}
