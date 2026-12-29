import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Camera, PackagePlus, Search } from 'lucide-react';
import { authenticatedFetch } from '../../../lib/supabase/api';
import { invalidateClientCache } from '../../../lib/supabase/clientCache';
import { getActiveExchangeRate } from '../../../lib/currency';
import { loadProducts, roundMoney, type M2Product } from '../data';
import { Mobile2ProductEditor } from './ProductEditor';
import { BarcodeScanner } from '../../../components/scanner/BarcodeScanner';
import { applyAtmInput, formatAtmNumber, parseDecimalInput } from '../../../lib/input/atmInput';
import {
  M2Empty,
  M2Error,
  M2Loading,
  M2PageHead,
  M2Sheet,
  M2Toast,
  formatUsd,
  useToast
} from '../ui';

type StockFilter = 'all' | 'low' | 'out';

const formatQty = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(2));

export function Mobile2Stock() {
  const navigate = useNavigate();
  const { message, show } = useToast();
  const rate = getActiveExchangeRate();

  const [products, setProducts] = useState<M2Product[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<StockFilter>('all');

  const [selected, setSelected] = useState<M2Product | null>(null);
  const [stockDraft, setStockDraft] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  /** null = cerrado; 'new' = alta; un producto = edición. */
  const [editorTarget, setEditorTarget] = useState<M2Product | 'new' | null>(null);
  const [isScannerOpen, setIsScannerOpen] = useState(false);

  const reload = useCallback(async () => {
    setIsLoading(true);
    const result = await loadProducts();
    if (result.ok) {
      setProducts(result.data || []);
      setError(null);
    } else {
      setError(result.error || 'No se pudo cargar la mercancía.');
    }
    setIsLoading(false);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const totals = useMemo(() => {
    // Valor del inventario a costo: existencia × costo unitario de cada producto.
    const costValue = Math.round(
      products.reduce((sum, product) => sum + product.stock * product.costUsd, 0) * 100
    ) / 100;
    const low = products.filter((product) => product.stock > 0 && product.stock <= product.minStock).length;
    const out = products.filter((product) => product.stock <= 0).length;
    return { costValue, low, out };
  }, [products]);

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return products
      .filter((product) => {
        if (filter === 'low') return product.stock > 0 && product.stock <= product.minStock;
        if (filter === 'out') return product.stock <= 0;
        return true;
      })
      .filter((product) => {
        if (!term) return true;
        return (
          product.name.toLowerCase().includes(term) ||
          product.sku.toLowerCase().includes(term) ||
          product.barcode.toLowerCase().includes(term) ||
          product.category.toLowerCase().includes(term)
        );
      })
      .sort((a, b) => {
        const aLow = a.stock <= a.minStock ? 0 : 1;
        const bLow = b.stock <= b.minStock ? 0 : 1;
        if (aLow !== bLow) return aLow - bLow;
        return a.name.localeCompare(b.name, 'es');
      })
      .slice(0, 150);
  }, [products, search, filter]);

  const openProduct = (product: M2Product) => {
    setSelected(product);
    setStockDraft(formatAtmNumber(product.stock, product.allowDecimal ? 3 : 0));
  };

  const saveStock = async () => {
    if (!selected) return;
    const parsed = parseDecimalInput(stockDraft);
    if (!Number.isFinite(parsed) || parsed < 0) {
      show('Escribe una cantidad válida.');
      return;
    }
    setIsSaving(true);
    try {
      const res = await authenticatedFetch('/api/inventory/adjustments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sku: selected.sku,
          adjustment_type: 'CORRECCION',
          quantity: roundMoney(parsed),
          reason: 'Conteo desde Móvil 2',
          exchange_rate: rate
        })
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        show(json?.error || 'No se pudo actualizar la mercancía.');
        return;
      }
      invalidateClientCache('products');
      setProducts((prev) =>
        prev.map((product) =>
          product.sku === selected.sku ? { ...product, stock: roundMoney(parsed) } : product
        )
      );
      setSelected(null);
      show(`Mercancía actualizada: ${formatQty(parsed)} ${selected.unit.toLowerCase()}.`);
    } catch {
      show('No se pudo actualizar la mercancía.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="m2-screen">
      <M2PageHead title="Mercancía" onBack={() => navigate('/movil2')} />

      <button
        type="button"
        className="m2-btn m2-btn--primary m2-btn--block"
        onClick={() => setEditorTarget('new')}
      >
        <PackagePlus size={19} strokeWidth={2.4} aria-hidden="true" />
        Registrar producto
      </button>

      <div className="m2-grid-2">
        <div className="m2-stat">
          <span className="m2-stat__label">Valoración Total (Costo)</span>
          <span className="m2-stat__value">{formatUsd(totals.costValue)}</span>
          <span className="m2-stat__hint">{products.length} productos</span>
        </div>
        <div className="m2-stat">
          <span className="m2-stat__label">Por reponer</span>
          <span className="m2-stat__value m2-tone-down">{totals.out + totals.low}</span>
          <span className="m2-stat__hint">{totals.out} agotados</span>
        </div>
      </div>

      <div className="m2-search m2-search--scan">
        <span className="m2-search__icon" aria-hidden="true">
          <Search size={20} />
        </span>
        <input
          className="m2-input"
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Buscar mercancía"
          aria-label="Buscar mercancía"
        />
        <button
          type="button"
          className="m2-search__scan"
          onClick={() => setIsScannerOpen(true)}
          aria-label="Escanear código"
          title="Escanear código"
        >
          <Camera size={20} />
        </button>
      </div>

      <div className="m2-tabs">
        {(
          [
            { id: 'all', label: 'Todo' },
            { id: 'low', label: 'Bajo' },
            { id: 'out', label: 'Agotado' }
          ] as Array<{ id: StockFilter; label: string }>
        ).map((option) => (
          <button
            key={option.id}
            type="button"
            className={`m2-tab${filter === option.id ? ' is-active' : ''}`}
            onClick={() => setFilter(option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>

      {error ? <M2Error message={error} /> : null}
      {isLoading ? <M2Loading label="Cargando mercancía…" /> : null}

      {!isLoading && visible.length === 0 ? (
        <M2Empty title="Sin resultados" hint="No hay mercancía que coincida con esta búsqueda." />
      ) : null}

      <div className="m2-card m2-card--flat">
        <div className="m2-card__body">
          <div className="m2-list">
            {visible.map((product) => {
              const isOut = product.stock <= 0;
              const isLow = !isOut && product.stock <= product.minStock;
              return (
                <button
                  key={product.sku}
                  type="button"
                  className="m2-row"
                  style={{ width: '100%', background: 'none', border: 0, borderBottom: '1px solid var(--m2-soft)', textAlign: 'left' }}
                  onClick={() => openProduct(product)}
                >
                  <span className={`m2-dot ${isOut ? 'm2-dot--bad' : isLow ? 'm2-dot--warn' : 'm2-dot--ok'}`} aria-hidden="true" />
                  <div className="m2-row__main">
                    <div className="m2-row__title">{product.name}</div>
                    <div className="m2-row__sub">
                      {product.category} · {product.sku}
                    </div>
                  </div>
                  <div className="m2-row__value">
                    {formatQty(product.stock)}
                    <div className="m2-row__sub" style={{ fontWeight: 400 }}>
                      {formatUsd(product.priceUsd)}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {selected ? (
        <M2Sheet title="Mercancía" onClose={() => setSelected(null)}>
          <div>
            <div className="m2-row__title" style={{ fontSize: 18 }}>
              {selected.name}
            </div>
            <div className="m2-meta">
              {selected.category} · {selected.sku}
            </div>
          </div>

          <div className="m2-card">
            <div className="m2-inline">
              <span className="m2-meta">Precio de venta</span>
              <span className="m2-amount m2-amount--md">{formatUsd(selected.priceUsd)}</span>
            </div>
            <div className="m2-inline" style={{ marginTop: 6 }}>
              <span className="m2-meta">Existencia actual</span>
              <span className="m2-amount m2-amount--md">
                {formatQty(selected.stock)} {selected.unit.toLowerCase()}
              </span>
            </div>
          </div>

          <label className="m2-field">
            <span className="m2-field__label">Existencia contada</span>
            <input
              className="m2-input"
              type="text"
              inputMode="decimal"
              value={stockDraft}
              onChange={(event) => setStockDraft(applyAtmInput(event.target.value, selected.allowDecimal ? 3 : 0).display)}
              placeholder={selected.allowDecimal ? '0,000' : '0'}
            />
          </label>

          <button
            type="button"
            className="m2-btn m2-btn--yellow m2-btn--block"
            onClick={() => {
              const target = selected;
              setSelected(null);
              setEditorTarget(target);
            }}
          >
            Editar producto
          </button>

          <button
            type="button"
            className="m2-btn m2-btn--primary m2-btn--block m2-btn--cta"
            onClick={saveStock}
            disabled={isSaving}
          >
            {isSaving ? 'Guardando…' : 'Guardar conteo'}
          </button>
        </M2Sheet>
      ) : null}

      {editorTarget ? (
        <Mobile2ProductEditor
          product={editorTarget === 'new' ? null : editorTarget}
          products={products}
          onClose={() => setEditorTarget(null)}
          onSaved={reload}
        />
      ) : null}

      <BarcodeScanner
        open={isScannerOpen}
        onClose={() => setIsScannerOpen(false)}
        onDetected={(code) => setSearch(code.value)}
        title="Buscar por código"
        variant="m2"
      />

      <M2Toast message={message} />
    </div>
  );
}
