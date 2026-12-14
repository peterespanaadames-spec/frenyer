import { useEffect, useMemo, useState } from 'react';
import { Scale, X } from 'lucide-react';
import { Button } from '../ui/Button';
import { convertUSDtoVES, formatUSD, formatVES } from '../../lib/currency';
import {
  BASE_PER_UNIT,
  baseToDecimalText,
  formatBaseQuantity,
  parseDecimal,
  splitBaseUnits,
  type MeasureType
} from '../../lib/inventory/measure';

interface QuantityModalProps {
  isOpen: boolean;
  productName: string;
  sku?: string;
  measureType: MeasureType;
  /** Cantidad actual de la línea expresada en unidad mínima. */
  initialBase: number;
  onClose: () => void;
  onConfirm: (base: number) => void;
  /** Texto del botón principal. Por defecto «Enviar al carrito» en venta. */
  confirmLabel?: string;
  title?: string;
  /**
   * sale: cobro en el POS (precio, subtotal y stock disponible).
   * amount: captura para inventario (solo la cantidad).
   */
  variant?: 'sale' | 'amount';
  /** Precio de la unidad mayor (1 kg, 1 L, 1 m o 1 unidad). */
  unitPriceUSD?: number;
  exchangeRate?: number;
  /** Existencia disponible en unidad mínima. Sin valor = sin tope. */
  availableBase?: number;
  /** Permite confirmar cero (por ejemplo, stock mínimo). */
  allowZero?: boolean;
}

/**
 * Pantalla de captura de cantidades fraccionadas.
 * Acepta kilos/gramos, litros/mililitros y metros/milímetros por separado,
 * o un decimal (1.250). Devuelve siempre la unidad mínima entera para que la
 * venta o el ajuste de inventario descuenten gramos, mililitros o milímetros
 * exactos.
 */
export function QuantityModal({
  isOpen,
  productName,
  sku,
  measureType,
  initialBase,
  onClose,
  onConfirm,
  confirmLabel,
  title,
  variant = 'sale',
  unitPriceUSD = 0,
  exchangeRate = 0,
  availableBase,
  allowZero = false
}: QuantityModalProps) {
  const isUnit = measureType === 'UNIDAD';
  const isSale = variant === 'sale';
  const majorUnit = measureType === 'PESO' ? 'kg' : measureType === 'VOLUMEN' ? 'L' : 'm';
  const minorUnit = measureType === 'PESO' ? 'g' : measureType === 'VOLUMEN' ? 'ml' : 'mm';
  const hasStockLimit = availableBase !== undefined && availableBase !== null;

  const [majorText, setMajorText] = useState('0');
  const [minorText, setMinorText] = useState('0');
  const [decimalText, setDecimalText] = useState('0');
  const [lastEdited, setLastEdited] = useState<'parts' | 'decimal'>('decimal');
  const [error, setError] = useState<string | null>(null);

  // Al abrir (o cambiar de producto) se parte de la cantidad actual.
  useEffect(() => {
    if (!isOpen) return;
    const start = Math.max(0, Math.round(Number(initialBase) || 0));
    const parts = splitBaseUnits(start, measureType);
    setMajorText(String(parts.major));
    setMinorText(String(parts.minor));
    setDecimalText(baseToDecimalText(start, measureType));
    setLastEdited('decimal');
    setError(null);
  }, [isOpen, initialBase, measureType]);

  // Cierre con Escape: mismo comportamiento que el resto de pantallas del POS.
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const base = useMemo(() => {
    if (isUnit) {
      const value = parseDecimal(decimalText);
      return value === null ? 0 : Math.round(value);
    }
    if (lastEdited === 'decimal') {
      const value = parseDecimal(decimalText);
      return value === null ? 0 : Math.round(value * BASE_PER_UNIT[measureType]);
    }
    const major = parseDecimal(majorText) ?? 0;
    const minor = parseDecimal(minorText) ?? 0;
    return Math.max(0, Math.round(major * BASE_PER_UNIT[measureType] + minor));
  }, [decimalText, isUnit, lastEdited, majorText, measureType, minorText]);

  const subtotalUSD = useMemo(() => {
    const perUnit = BASE_PER_UNIT[measureType];
    return Math.round((unitPriceUSD * (base / perUnit)) * 100) / 100;
  }, [base, measureType, unitPriceUSD]);

  const subtotalVES = useMemo(
    () => convertUSDtoVES(subtotalUSD, exchangeRate || 0),
    [exchangeRate, subtotalUSD]
  );

  const maxBase = hasStockLimit ? Math.max(0, Math.round(Number(availableBase) || 0)) : Infinity;
  const overStock = hasStockLimit && base > maxBase;
  const belowMinimum = allowZero ? base < 0 : base <= 0;

  const handlePartsChange = (nextMajor: string, nextMinor: string) => {
    setMajorText(nextMajor);
    setMinorText(nextMinor);
    setLastEdited('parts');
    setError(null);
    const major = parseDecimal(nextMajor) ?? 0;
    const minor = parseDecimal(nextMinor) ?? 0;
    const nextBase = Math.max(0, Math.round(major * BASE_PER_UNIT[measureType] + minor));
    setDecimalText(baseToDecimalText(nextBase, measureType));
  };

  const handleDecimalChange = (value: string) => {
    setDecimalText(value);
    setLastEdited('decimal');
    setError(null);
    const parsed = parseDecimal(value);
    const nextBase = parsed === null ? 0 : Math.round(parsed * BASE_PER_UNIT[measureType]);
    if (!isUnit) {
      const parts = splitBaseUnits(nextBase, measureType);
      setMajorText(String(parts.major));
      setMinorText(String(parts.minor));
    }
  };

  const handleConfirm = () => {
    if (belowMinimum) {
      setError(
        allowZero
          ? 'La cantidad no puede ser negativa.'
          : 'Ingresa una cantidad mayor que cero.'
      );
      return;
    }
    if (overStock) {
      setError(
        `Solo hay ${formatBaseQuantity(maxBase, measureType)} disponibles de "${productName}".`
      );
      return;
    }
    onConfirm(base);
  };

  if (!isOpen) return null;

  const defaultConfirmLabel = isSale ? 'Enviar al carrito' : 'Usar cantidad';

  return (
    <div className="modal-overlay quantity-modal-overlay" onClick={onClose}>
      <div
        className="modal-container quantity-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="quantity-modal-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="quantity-modal__header">
          <div className="quantity-modal__heading">
            <div className="quantity-modal__icon" aria-hidden="true">
              <Scale size={20} />
            </div>
            <div>
              <h3 id="quantity-modal-title">
                {title || (isSale ? 'Cantidad exacta' : 'Cantidad en inventario')}
              </h3>
              <p>
                {productName}
                {sku ? ` · ${sku}` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="quantity-modal__close"
            onClick={onClose}
            aria-label="Cerrar"
          >
            <X size={18} />
          </button>
        </div>

        {isUnit ? (
          <div className="field">
            <label htmlFor="quantity-units">Unidades</label>
            <input
              id="quantity-units"
              className="input"
              type="number"
              inputMode="numeric"
              min="0"
              step="1"
              autoFocus
              value={decimalText}
              onChange={(event) => handleDecimalChange(event.target.value)}
              onFocus={(event) => event.target.select()}
            />
          </div>
        ) : (
          <>
            <div className="quantity-modal__units">
              <div className="field">
                <label htmlFor="quantity-major">Cantidad ({majorUnit})</label>
                <input
                  id="quantity-major"
                  className="input"
                  type="number"
                  inputMode="numeric"
                  min="0"
                  step="1"
                  autoFocus
                  value={majorText}
                  onChange={(event) => handlePartsChange(event.target.value, minorText)}
                  onFocus={(event) => event.target.select()}
                />
              </div>
              <div className="field">
                <label htmlFor="quantity-minor">Resto ({minorUnit})</label>
                <input
                  id="quantity-minor"
                  className="input"
                  type="number"
                  inputMode="numeric"
                  min="0"
                  step="1"
                  value={minorText}
                  onChange={(event) => handlePartsChange(majorText, event.target.value)}
                  onFocus={(event) => event.target.select()}
                />
              </div>
            </div>

            <div className="quantity-modal__decimal field">
              <label htmlFor="quantity-decimal">
                {lastEdited === 'parts'
                  ? `Equivale en ${majorUnit} (también puedes escribirlo aquí)`
                  : `Escribe la cantidad en ${majorUnit} (ej. 1.250)`}
              </label>
              <input
                id="quantity-decimal"
                className="input"
                type="text"
                inputMode="decimal"
                value={decimalText}
                onChange={(event) => handleDecimalChange(event.target.value)}
                onFocus={(event) => event.target.select()}
              />
            </div>
          </>
        )}

        <div className="quantity-modal__summary">
          <div>
            <span className="muted small">Cantidad</span>
            <b>{formatBaseQuantity(base, measureType)}</b>
          </div>
          {isSale ? (
            <div className="quantity-modal__totals">
              <span className="muted small">Subtotal</span>
              <b>{formatUSD(subtotalUSD)}</b>
              <span className="muted small">{formatVES(subtotalVES)}</span>
            </div>
          ) : (
            <div className="quantity-modal__totals">
              <span className="muted small">En {isUnit ? 'unidades' : majorUnit}</span>
              <b>
                {isUnit ? base : `${baseToDecimalText(base, measureType)} ${majorUnit}`}
              </b>
            </div>
          )}
        </div>

        {hasStockLimit && (
          <p className="quantity-modal__stock muted small">
            Disponible en inventario: {formatBaseQuantity(maxBase, measureType)}
          </p>
        )}

        {isSale && (
          <p className="quantity-modal__price muted small">
            Precio por {isUnit ? 'unidad' : majorUnit}: {formatUSD(unitPriceUSD)}
          </p>
        )}

        {error && (
          <p className="quantity-modal__error" role="alert">
            {error}
          </p>
        )}

        <div className="quantity-modal__actions">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" onClick={handleConfirm} disabled={belowMinimum || overStock}>
            {confirmLabel || defaultConfirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
