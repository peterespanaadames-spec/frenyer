/**
 * Helpers puros de tasas de cambio y redondeo monetario.
 *
 * Se comparten entre el servidor (api/server.ts) y las pruebas para garantizar
 * que la tasa aplicada, el vencimiento diario de la tasa manual y los importes
 * en USD/VES se calculen siempre con las mismas reglas y a 2 decimales.
 */

// Tasa por defecto heredada de versiones anteriores. Solo se usa para avisos
// de compatibilidad: una transacción nunca debe registrarse con esta tasa si
// el servidor tiene una tasa vigente distinta.
export const LEGACY_DEFAULT_RATE = 877.9;
// Variación máxima tolerada entre una tasa informada y la certificada.
export const RATE_MAX_DEVIATION = 0.2;

export type RateSource = 'MANUAL' | 'BCV' | null;

export interface ManualRateOverride {
  rate: number;
  /** Día calendario de Caracas en que se fijó la tasa manual (YYYY-MM-DD). */
  dayKey: string;
  currentRate?: number;
  futureRate?: number | null;
  isFutureApplied?: boolean;
  valueDate?: string;
}

/** Redondea una tasa a 4 decimales. */
export function roundRate(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 10000) / 10000 : 0;
}

/** Redondea un importe monetario a 2 decimales exactos. */
export function roundMoney(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

/** Una tasa utilizable debe ser un número finito mayor que 1. */
export function isUsableRate(value: unknown): value is number {
  const n = Number(value);
  return Number.isFinite(n) && n > 1;
}

/** Devuelve la fecha calendario (YYYY-MM-DD) en zona horaria de Caracas. */
export function caracasDateKey(date: Date | string | number = new Date()): string {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Caracas',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(d);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value || '';
  return `${pick('year')}-${pick('month')}-${pick('day')}`;
}

/**
 * La tasa manual solo rige durante el día calendario de Caracas en que se
 * fijó. Al pasar la medianoche vuelve a aplicarse la tasa BCV certificada.
 */
export function isManualRateActiveToday(
  manual: ManualRateOverride | null | undefined,
  todayKey: string
): boolean {
  if (!manual || !todayKey) return false;
  return manual.dayKey === todayKey && isUsableRate(manual.rate);
}

/**
 * Elige la tasa vigente de una organización: la manual activa hoy tiene
 * prioridad; si no, la tasa BCV certificada; si no hay ninguna, null.
 */
export function selectOrgAppliedRate(params: {
  manual?: ManualRateOverride | null;
  bcvRate?: number | null;
  todayKey: string;
}): { rate: number | null; source: RateSource } {
  const { manual, bcvRate, todayKey } = params;
  if (isManualRateActiveToday(manual, todayKey)) {
    return { rate: roundRate(manual!.rate), source: 'MANUAL' };
  }
  if (isUsableRate(bcvRate)) {
    return { rate: roundRate(bcvRate), source: 'BCV' };
  }
  return { rate: null, source: null };
}

/**
 * Calcula los importes canónicos de un pago: el monto en bolívares siempre
 * sale de multiplicar el monto en dólares por la tasa vigente resuelta por el
 * servidor, redondeado a 2 decimales.
 */
export function computePaymentAmounts(
  amountUsd: unknown,
  rate: unknown
): { amountUsd: number; amountVes: number; rate: number } {
  const usd = roundMoney(amountUsd);
  const appliedRate = roundRate(rate);
  return {
    amountUsd: usd,
    amountVes: roundMoney(usd * appliedRate),
    rate: appliedRate
  };
}

/**
 * Monto con el que se mueve una cuenta bancaria según su moneda: las cuentas
 * en VES reciben/pagan bolívares a la tasa vigente; las cuentas en USD operan
 * directamente en dólares.
 */
export function computeBankAmountForCurrency(
  amountUsd: unknown,
  rate: unknown,
  currency?: string | null
): { currency: 'USD' | 'VES'; amount: number; rate: number } {
  const usd = roundMoney(amountUsd);
  const appliedRate = roundRate(rate);
  const normalized = String(currency || 'USD').trim().toUpperCase();
  const resolvedCurrency: 'USD' | 'VES' = normalized === 'VES' ? 'VES' : 'USD';
  return {
    currency: resolvedCurrency,
    amount: resolvedCurrency === 'VES' ? roundMoney(usd * appliedRate) : usd,
    rate: appliedRate
  };
}

/**
 * Monto destino de una transferencia entre cuentas. Debe coincidir
 * exactamente con la conversión que valida la RPC bancaria atómica.
 */
export function computeBankTransferTargetAmount(params: {
  sourceAmount: unknown;
  rate: unknown;
  sourceCurrency?: string | null;
  targetCurrency?: string | null;
}): number {
  const sourceAmount = roundMoney(params.sourceAmount);
  const rate = roundRate(params.rate);
  const src = String(params.sourceCurrency || 'USD').trim().toUpperCase() === 'VES' ? 'VES' : 'USD';
  const tgt = String(params.targetCurrency || 'USD').trim().toUpperCase() === 'VES' ? 'VES' : 'USD';
  if (src === tgt) return sourceAmount;
  if (!isUsableRate(rate)) return 0;
  return src === 'VES'
    ? roundMoney(sourceAmount / rate)
    : roundMoney(sourceAmount * rate);
}
