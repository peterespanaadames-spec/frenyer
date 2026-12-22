import { withSessionInit } from '../supabase/api';

export interface RecoveryLinkParams {
  accessToken?: string;
  refreshToken?: string;
  tokenHash?: string;
  type?: string;
  error?: string;
}

/**
 * Lee los datos del enlace de recuperación (hash o query) y limpia la URL
 * para que el token no quede en el historial ni en el portapapeles.
 */
export function consumeRecoveryLink(): RecoveryLinkParams {
  if (typeof window === 'undefined') return {};
  const hash = window.location.hash.startsWith('#')
    ? window.location.hash.slice(1)
    : window.location.hash;
  const hashParams = new URLSearchParams(hash);
  const query = new URLSearchParams(window.location.search);
  const pick = (key: string) => hashParams.get(key) || query.get(key) || '';

  const params: RecoveryLinkParams = {
    accessToken: pick('access_token') || undefined,
    refreshToken: pick('refresh_token') || undefined,
    tokenHash: pick('token_hash') || undefined,
    type: pick('type') || undefined,
    error: pick('error_description') || pick('error') || undefined
  };

  if (params.accessToken || params.tokenHash || params.error) {
    try {
      const next = query.get('next');
      const cleanUrl = `${window.location.pathname}${next ? `?next=${encodeURIComponent(next)}` : ''}`;
      window.history.replaceState({}, document.title, cleanUrl);
    } catch {
      // Si el navegador bloquea replaceState, el token se descarta igual del estado.
    }
  }

  return params;
}

/** Regla de la nueva clave: 8-72, al menos una letra y un número. */
export function validateRecoveryPassword(password: string): string | null {
  if (!password) return 'Ingresa tu nueva contraseña.';
  if (password.length < 8) return 'La nueva contraseña debe tener al menos 8 caracteres.';
  if (password.length > 72) return 'La nueva contraseña no puede superar los 72 caracteres.';
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return 'La nueva contraseña debe incluir al menos una letra y un número.';
  }
  return null;
}

async function readJson(res: Response): Promise<any> {
  return res.json().catch(() => null);
}

/** Solicita el enlace de recuperación. El servidor responde genérico. */
export async function requestPasswordRecovery(email: string): Promise<string> {
  const res = await fetch(
    '/api/auth/recovery/request',
    withSessionInit({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim() })
    })
  );
  const json = await readJson(res);
  if (!res.ok || !json?.success) {
    throw new Error(json?.error || 'No se pudo enviar la solicitud de recuperación.');
  }
  return (
    json?.data?.message ||
    'Si el correo está registrado, te enviamos un enlace para restablecer tu clave.'
  );
}

/** Canjea el token del enlace y deja la sesión de recuperación en el servidor. */
export async function verifyRecoveryLink(params: {
  accessToken?: string;
  tokenHash?: string;
}): Promise<{ email: string }> {
  const res = await fetch(
    '/api/auth/recovery/verify',
    withSessionInit({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params)
    })
  );
  const json = await readJson(res);
  if (!res.ok || !json?.success) {
    throw new Error(json?.error || 'El enlace de recuperación es inválido o expiró.');
  }
  return { email: String(json?.data?.email || '') };
}

/** Fija la nueva clave; el servidor valida la cookie de recuperación. */
export async function completePasswordRecovery(password: string): Promise<string> {
  const res = await fetch(
    '/api/auth/recovery/complete',
    withSessionInit({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password })
    })
  );
  const json = await readJson(res);
  if (!res.ok || !json?.success) {
    throw new Error(json?.error || 'No se pudo actualizar la contraseña.');
  }
  return json?.data?.message || 'Contraseña actualizada. Inicia sesión con tu nueva clave.';
}
