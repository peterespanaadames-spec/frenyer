import { withSessionInit } from '../supabase/api';

/** Métodos de acceso disponibles en el inicio de sesión. */
export type LoginMethod = 'password' | 'code';

// Supabase genera códigos OTP de 6 a 10 dígitos según la configuración del
// proyecto (actualmente 8). La pantalla acepta todo ese rango.
export const OTP_CODE_MIN_LENGTH = 6;
export const OTP_CODE_MAX_LENGTH = 10;

const OTP_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Deja solo dígitos y limita el código al máximo admitido por Supabase. */
export function normalizeOtpCode(value: string): string {
  return String(value || '').replace(/\D/g, '').slice(0, OTP_CODE_MAX_LENGTH);
}

/** Valida el correo antes de pedir un código. */
export function validateOtpEmail(email: string): string | null {
  const clean = String(email || '').trim();
  if (!clean) return 'Ingresa tu correo electrónico.';
  if (!OTP_EMAIL_RE.test(clean)) return 'Ingresa un correo electrónico válido.';
  return null;
}

/** Regla del código: entre 6 y 10 dígitos numéricos. */
export function validateOtpCode(code: string): string | null {
  const clean = normalizeOtpCode(code);
  if (!clean) return 'Ingresa el código de acceso que enviamos a tu correo.';
  if (clean.length < OTP_CODE_MIN_LENGTH) {
    return 'El código está incompleto. Revisa el correo que te enviamos.';
  }
  if (clean.length > OTP_CODE_MAX_LENGTH) {
    return 'El código es demasiado largo. Revisa el correo que te enviamos.';
  }
  return null;
}

/** Solicita un código de acceso al correo. El servidor responde genérico. */
export async function requestLoginCode(email: string): Promise<string> {
  const res = await fetch(
    '/api/auth/otp/request',
    withSessionInit({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim() })
    })
  );
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.success) {
    throw new Error(json?.error || 'No se pudo enviar el código de acceso.');
  }
  return (
    json?.data?.message ||
    'Si el correo está registrado, te enviamos un código de acceso. Revisa también la carpeta de spam.'
  );
}
