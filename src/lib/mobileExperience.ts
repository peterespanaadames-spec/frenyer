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
/** Un teléfono en horizontal supera los 767 px de ancho pero no de alto. */
const SHORT_VIEWPORT = 500;

/** Ancho de pantalla propio de un teléfono (no de una tablet o escritorio). */
export function isMobileViewport(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT}px)`).matches;
  } catch {
    return window.innerWidth <= MOBILE_BREAKPOINT;
  }
}

function useMediaQuery(query: string, fallback: () => boolean): boolean {
  const [matches, setMatches] = useState(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.matchMedia(query).matches;
    } catch {
      return fallback();
    }
  });

  useEffect(() => {
    let media: MediaQueryList | null = null;
    try {
      media = window.matchMedia(query);
    } catch {
      media = null;
    }
    if (!media) return;
    const sync = () => setMatches(media!.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media!.removeEventListener('change', sync);
  }, [query]);

  return matches;
}

/** Versión reactiva de `isMobileViewport`: se actualiza al girar o redimensionar. */
export function useIsMobileViewport(): boolean {
  return useMediaQuery(
    `(max-width: ${MOBILE_BREAKPOINT}px)`,
    () => window.innerWidth <= MOBILE_BREAKPOINT
  );
}

/** Teléfono en cualquier orientación, sin depender de React. */
export function isPhoneViewport(): boolean {
  if (typeof window === 'undefined') return false;
  return isMobileViewport() || window.innerHeight <= SHORT_VIEWPORT;
}

/**
 * Teléfono en cualquier orientación: vertical por ancho, horizontal por alto.
 * Al girar el celular el ancho puede pasar de 767 px, pero el alto sigue siendo
 * de teléfono; así Móvil 2 no expulsa al panel al rotar.
 */
export function useIsPhoneViewport(): boolean {
  const isNarrow = useIsMobileViewport();
  const isShort = useMediaQuery(
    `(max-height: ${SHORT_VIEWPORT}px)`,
    () => window.innerHeight <= SHORT_VIEWPORT
  );
  return isNarrow || isShort;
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
 * Si ya se eligió Móvil 2, se respeta también en horizontal (el ancho supera
 * 767 px pero el alto sigue siendo de teléfono).
 */
export function resolveMobileLanding(): string | null {
  const version = getMobileVersion();
  if (version === 'movil2' && isPhoneViewport()) return '/movil2';
  if (!isMobileViewport()) return null;
  if (version === 'movil1') return '/dashboard';
  return '/movil';
}

/** Ruta que corresponde a cada versión. */
export function routeForVersion(version: MobileVersion): string {
  return version === 'movil2' ? '/movil2' : '/dashboard';
}
