import { useEffect, useMemo, useState } from 'react';
import { Scale, X } from 'lucide-react';
import { Button } from '../ui/Button';
import { convertUSDtoVES, formatUSD, formatVES } from '../../lib/currency';
import {
  BASE_PER_UNIT,
  baseToDecimalText,
  formatBaseQuantity,
  parseDecimal,
  type MeasureType
} from '../../lib/inventory/measure';
import { applyAtmInput, formatAtmNumber } from '../../lib/input/atmInput';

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
 * Un solo campo en la unidad mayor (kg, L, m o unidades) que acepta coma o
 * punto decimal. Devuelve siempre la unidad mínima entera para que la venta o
 * el ajuste de inventario descuenten gramos, mililitros o milímetros exactos.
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
  const majorUnit = measureType === 'PESO' ? 'kg' : measureType === 'VOLUMEN' ? 'L' : measureType === 'LONGITUD' ? 'm' : 'unidad';
  const hasStockLimit = availableBase !== undefined && availableBase !== null;

  const [quantityText, setQuantityText] = useState('0');
  const [error, setError] = useState<string | null>(null);

  // Al abrir (o cambiar de producto) se parte de la cantidad actual.
  useEffect(() => {
    if (!isOpen) return;
    const start = Math.max(0, Math.round(Number(initialBase) || 0));
    const decimals = isUnit ? 0 : 3;
    const majorValue = start / BASE_PER_UNIT[measureType];
    setQuantityText(formatAtmNumber(majorValue, decimals));
    setError(null);
  }, [isOpen, initialBase, measureType, isUnit]);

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
    const value = parseDecimal(quantityText);
    if (value === null) return 0;
    if (isUnit) return Math.round(value);
    return Math.round(value * BASE_PER_UNIT[measureType]);
  }, [isUnit, measureType, quantityText]);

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

  const handleQuantityChange = (value: string) => {
    const decimals = isUnit ? 0 : 3;
    setQuantityText(applyAtmInput(value, decimals).display);
    setError(null);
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

        <div className="field quantity-modal__single">
          <label htmlFor="quantity-value">
            {isUnit ? 'Unidades' : `Cantidad (${majorUnit})`}
          </label>
          <input
            id="quantity-value"
            className="input"
            type="text"
            inputMode="numeric"
            autoFocus
            value={quantityText}
            placeholder={isUnit ? '0' : '0,000'}
            onChange={(event) => handleQuantityChange(event.target.value)}
            onFocus={(event) => event.target.select()}
          />
          {!isUnit ? (
            <span className="muted small" style={{ fontSize: 11, marginTop: 4, display: 'block' }}>
              Escribe la cantidad en {majorUnit} (entrada tipo cajero autom?tico).
            </span>
          ) : null}
        </div>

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
