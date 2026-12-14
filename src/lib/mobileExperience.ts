/**
 * Selector de experiencia móvil.
 *
 * Frenyer mantiene dos variantes móviles:
 *  - «Móvil 1»: la aplicación responsive actual (mismas rutas del panel).
 *  - «Móvil 2»: la variante nueva bajo /movil2 con diseño propio.
 *
 * La elección se guarda en localStorage. En escritorio nada de esto se activa:
 * las rutas y el enrutamiento existentes siguen exactamente igual.
 */

import { useEffect, useState } from 'react';

export type MobileVersion = 'movil1' | 'movil2';

const STORAGE_KEY = 'frenyer_mobile_version';
const MOBILE_BREAKPOINT = 767;

/** Ancho de pantalla propio de un teléfono (no de una tablet o escritorio). */
export function isMobileViewport(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT}px)`).matches;
  } catch {
    return window.innerWidth <= MOBILE_BREAKPOINT;
  }
}

/** Versión reactiva de `isMobileViewport`: se actualiza al girar o redimensionar. */
export function useIsMobileViewport(): boolean {
  const [isMobile, setIsMobile] = useState(() => isMobileViewport());

  useEffect(() => {
    let query: MediaQueryList | null = null;
    try {
      query = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT}px)`);
    } catch {
      query = null;
    }
    if (!query) return;
    const sync = () => setIsMobile(query!.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query!.removeEventListener('change', sync);
  }, []);

  return isMobile;
}

export function getMobileVersion(): MobileVersion | null {
  if (typeof window === 'undefined') return null;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === 'movil1' || stored === 'movil2' ? stored : null;
  } catch {
    return null;
  }
}

export function setMobileVersion(version: MobileVersion): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, version);
  } catch {
    // Sin almacenamiento la elección vale solo para esta visita.
  }
}

export function clearMobileVersion(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignorar.
  }
}

/**
 * Destino al iniciar sesión desde un teléfono.
 * Devuelve null en escritorio para que el flujo actual no cambie.
 */
export function resolveMobileLanding(): string | null {
  if (!isMobileViewport()) return null;
  const version = getMobileVersion();
  if (version === 'movil2') return '/movil2';
  if (version === 'movil1') return '/dashboard';
  return '/movil';
}

/** Ruta que corresponde a cada versión. */
export function routeForVersion(version: MobileVersion): string {
  return version === 'movil2' ? '/movil2' : '/dashboard';
}
