/**
 * Máscara tipo cajero (ATM/POS) para montos y cantidades.
 * - Solo dígitos (0-9).
 * - Cada dígito entra por la derecha y desplaza al resto a la izquierda.
 * - Nunca queda vacío: el mínimo es 0 / 0,00.
 */

const MAX_DIGITS = 12;

const onlyDigits = (value: string): string => String(value || '').replace(/\D/g, '');

const clampDigits = (digits: string): string => {
  const clean = onlyDigits(digits).replace(/^0+(?=\d)/, '');
  if (!clean) return '';
  return clean.slice(-MAX_DIGITS);
};

/** Formatea una cadena de dígitos como monto/cantidad con `decimals` decimales. */
export function formatAtmDigits(digits: string, decimals: number): string {
  const safeDecimals = Math.max(0, Math.floor(decimals));
  const clean = clampDigits(digits);
  if (safeDecimals === 0) {
    return clean || '0';
  }
  const padded = clean.padStart(safeDecimals + 1, '0');
  const intPart = padded.slice(0, -safeDecimals).replace(/^0+(?=\d)/, '') || '0';
  const fracPart = padded.slice(-safeDecimals);
  return `${intPart},${fracPart}`;
}

/** Convierte un número a texto de dígitos ATM (sin separadores). */
export function digitsFromNumber(value: number, decimals: number): string {
  const safeDecimals = Math.max(0, Math.floor(decimals));
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return '';
  const factor = 10 ** safeDecimals;
  return clampDigits(String(Math.round(Math.abs(numeric) * factor)));
}

/** Valor numérico representado por una cadena de dígitos ATM. */
export function numberFromAtmDigits(digits: string, decimals: number): number {
  const safeDecimals = Math.max(0, Math.floor(decimals));
  const clean = clampDigits(digits);
  if (!clean) return 0;
  return Number(clean) / 10 ** safeDecimals;
}

/** Formatea un número para mostrarlo en un input ATM. */
export function formatAtmNumber(value: number, decimals: number): string {
  return formatAtmDigits(digitsFromNumber(value, decimals), decimals);
}

/** Aplica un cambio de input (tecleo/pegado/borrado) y devuelve estado ATM. */
export function applyAtmInput(rawValue: string, decimals: number): {
  digits: string;
  display: string;
  number: number;
} {
  const digits = clampDigits(rawValue);
  return {
    digits,
    display: formatAtmDigits(digits, decimals),
    number: numberFromAtmDigits(digits, decimals)
  };
}

/** Convierte texto libre (coma/punto) a número, útil para compatibilidad. */
export function parseDecimalInput(text: string): number {
  const cleaned = String(text ?? '').replace(/[^\d.,-]/g, '').trim();
  if (!cleaned) return 0;
  const negative = cleaned.startsWith('-');
  const unsigned = cleaned.replace(/-/g, '');
  const lastComma = unsigned.lastIndexOf(',');
  const lastDot = unsigned.lastIndexOf('.');
  let normalized = unsigned;
  if (lastComma > -1 && lastDot > -1) {
    normalized =
      lastComma > lastDot
        ? unsigned.replace(/\./g, '').replace(',', '.')
        : unsigned.replace(/,/g, '');
  } else if (lastComma > -1) {
    normalized = unsigned.replace(',', '.');
  } else if (lastDot > -1 && /^\d{1,3}(\.\d{3})+$/.test(unsigned)) {
    normalized = unsigned.replace(/\./g, '');
  }
  const value = Number(normalized);
  if (!Number.isFinite(value)) return 0;
  const result = negative ? -value : value;
  return Math.round(result * 1000) / 1000;
}
