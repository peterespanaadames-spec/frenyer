/**
 * Recordatorio de pago por WhatsApp para cuentas por cobrar / fiados.
 * Centraliza el formateo del teléfono, el saludo por hora, el mensaje
 * bimonetario y el enlace wa.me que abren todas las versiones de la app.
 */

import { formatUSD, formatVES, getActiveExchangeRate } from './currency';
import { authenticatedFetch } from './supabase/api';

const VENEZUELA_MOBILE_PREFIXES = ['0412', '0414', '0424', '0416', '0426'];

export interface PaymentReminderInput {
  customerName: string;
  businessName: string;
  docNumber: string;
  amountUsd: number;
  /** Tasa USD→VES con la que se muestra el monto en bolívares. */
  rate?: number;
  now?: Date;
}

/** Limpia espacios, guiones y paréntesis y devuelve el número listo para wa.me. */
export function formatWhatsAppPhone(phone: string): string {
  const raw = String(phone || '').trim();
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0058')) return `58${digits.slice(4)}`;
  if (digits.startsWith('58')) return digits;
  if (digits.length === 11 && digits.startsWith('0')) {
    const localPrefix = digits.slice(0, 4);
    if (VENEZUELA_MOBILE_PREFIXES.includes(localPrefix) || /^0\d{10}$/.test(digits)) {
      return `58${digits.slice(1)}`;
    }
  }
  if (digits.length === 10) return `58${digits}`;
  return digits;
}

/** Saludo según la hora local del dispositivo. */
export function greetingForHour(date: Date = new Date()): string {
  const hour = date.getHours();
  if (hour < 12) return 'buenos días';
  if (hour < 19) return 'buenas tardes';
  return 'buenas noches';
}

/** Mensaje de recordatorio de pago con saldo en USD y Bs. */
export function buildPaymentReminderMessage(input: PaymentReminderInput): string {
  const customerName = String(input.customerName || '').trim() || 'cliente';
  const businessName = String(input.businessName || '').trim() || 'nuestro negocio';
  const docNumber = String(input.docNumber || '').trim() || 'S/N';
  const amountUsd = Math.round((Number(input.amountUsd) || 0) * 100) / 100;
  const rate =
    input.rate && Number.isFinite(input.rate) && input.rate > 0
      ? input.rate
      : getActiveExchangeRate();
  const amountVes = Math.round(amountUsd * rate * 100) / 100;
  const greeting = greetingForHour(input.now || new Date());
  const amount = `${formatUSD(amountUsd, '$ ')} / ${formatVES(amountVes)}`;

  return [
    `Hola, ${greeting}, ${customerName}. 👋`,
    `Le saludamos cordialmente desde ${businessName}. Le escribimos para recordarle de manera amable que tiene un saldo pendiente registrado en nuestro sistema correspondiente a la Nota/Factura N.° ${docNumber}, por un monto de ${amount}.`,
    `Agradecemos mucho si puede comunicarse con nosotros o pasar por el local a la brevedad posible para coordinar su pago. ¡Quedamos a su orden y muchas gracias por su preferencia! 🤝`
  ].join('\n');
}

/** Enlace wa.me con el teléfono normalizado y el mensaje codificado. */
export function buildPaymentReminderUrl(input: PaymentReminderInput & { phone: string }): string {
  const target = formatWhatsAppPhone(input.phone);
  if (!target) return '';
  const message = buildPaymentReminderMessage(input);
  return `https://wa.me/${target}?text=${encodeURIComponent(message)}`;
}

/** Fecha legible del último recordatorio enviado. */
export function formatReminderTimestamp(iso?: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('es-VE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

export interface ReminderSaveResult {
  saved: boolean;
  timestamp: string;
}

/**
 * Guarda `ultimo_recordatorio_at` en la cuenta por cobrar. No bloquea el envío:
 * si la migración 0050 aún no está aplicada devuelve saved=false.
 */
export async function recordPaymentReminder(receivableId: string): Promise<ReminderSaveResult> {
  try {
    const res = await authenticatedFetch(
      `/api/accounts-receivable/${encodeURIComponent(receivableId)}/reminder`,
      { method: 'POST' }
    );
    const json = await res.json().catch(() => null);
    if (res.ok && json?.success) {
      const timestamp = String(json?.data?.ultimo_recordatorio_at || '');
      return { saved: Boolean(json?.saved) && Boolean(timestamp), timestamp };
    }
  } catch {
    // El envío por WhatsApp ya ocurrió; el guardado es opcional.
  }
  return { saved: false, timestamp: '' };
}
