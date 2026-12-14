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
  /** Precio de la unidad mayor (1 kg, 1 L o 1 unidad). */
  unitPriceUSD: number;
  exchangeRate: number;
  /** Existencia disponible en unidad mínima (g, ml o unidades). */
  availableBase: number;
  /** Cantidad actual de la línea expresada en unidad mínima. */
  initialBase: number;
  onClose: () => void;
  onConfirm: (base: number) => void;
}

/**
 * Selección exacta de cantidad para productos fraccionados.
 * Acepta kilos/gramos y litros/mililitros por separado, o un decimal (1.250).
 * El subtotal se calcula de forma proporcional y se confirma en unidad mínima
 * entera para que la venta descuente gramos o mililitros exactos.
 */
export function QuantityModal({
  isOpen,
  productName,
  sku,
  measureType,
  unitPriceUSD,
  exchangeRate,
  availableBase,
  initialBase,
  onClose,
  onConfirm
}: QuantityModalProps) {
  const isUnit = measureType === 'UNIDAD';
  const majorUnit = measureType === 'PESO' ? 'kg' : measureType === 'VOLUMEN' ? 'L' : 'unidad';
  const minorUnit = measureType === 'PESO' ? 'g' : 'ml';

  const [majorText, setMajorText] = useState('0');
  const [minorText, setMinorText] = useState('0');
  const [decimalText, setDecimalText] = useState('0');
  const [lastEdited, setLastEdited] = useState<'parts' | 'decimal'>('decimal');
  const [error, setError] = useState<string | null>(null);

  // Al abrir (o cambiar de producto) se parte de la cantidad actual del carrito.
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

  // Cierre con Escape: mismo comportamiento que el resto de modales del POS.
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
    () => convertUSDtoVES(subtotalUSD, exchangeRate),
    [exchangeRate, subtotalUSD]
  );

  const maxBase = Math.max(0, Math.round(Number(availableBase) || 0));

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
    if (base <= 0) {
      setError('Ingresa una cantidad mayor que cero.');
      return;
    }
    if (base > maxBase) {
      setError(
        `Solo hay ${formatBaseQuantity(maxBase, measureType)} disponibles de "${productName}".`
      );
      return;
    }
    onConfirm(base);
  };

  if (!isOpen) return null;

  return (
    <div className="modal-overlay" onClick={onClose}>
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
              <h3 id="quantity-modal-title">Cantidad exacta</h3>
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
              min="1"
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
            <span className="muted small">Cantidad a vender</span>
            <b>{formatBaseQuantity(base, measureType)}</b>
          </div>
          <div className="quantity-modal__totals">
            <span className="muted small">Subtotal</span>
            <b>{formatUSD(subtotalUSD)}</b>
            <span className="muted small">{formatVES(subtotalVES)}</span>
          </div>
        </div>

        <p className="quantity-modal__stock muted small">
          Disponible en inventario: {formatBaseQuantity(maxBase, measureType)}
        </p>

        {error && (
          <p className="quantity-modal__error" role="alert">
            {error}
          </p>
        )}

        <div className="quantity-modal__actions">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" onClick={handleConfirm} disabled={base <= 0 || base > maxBase}>
            Aplicar cantidad
          </Button>
        </div>
      </div>
    </div>
  );
}
