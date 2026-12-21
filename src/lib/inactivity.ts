// Historial de actividad del bloqueo por inactividad.
// Vive en sessionStorage para que una recarga no quite el bloqueo, y se
// restablece siempre que comienza o termina una sesión del usuario.

export const LAST_ACTIVITY_KEY = 'frenyer_last_activity';

export function readStoredActivity(): number | null {
  try {
    const value = Number(sessionStorage.getItem(LAST_ACTIVITY_KEY));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

export function storeActivity(timestamp: number): void {
  try {
    sessionStorage.setItem(LAST_ACTIVITY_KEY, String(timestamp));
  } catch {
    // Sin sessionStorage el bloqueo sigue funcionando solo en memoria.
  }
}

/**
 * Nueva sesión o cierre de sesión: el historial de la pestaña anterior no
 * debe bloquear (ni deslocar) al usuario recién autenticado.
 */
export function resetStoredActivity(): void {
  try {
    sessionStorage.removeItem(LAST_ACTIVITY_KEY);
  } catch {
    // Sin sessionStorage no hay nada que limpiar.
  }
}
