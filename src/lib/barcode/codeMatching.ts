/**
 * Utilidades puras para interpretar lo que devuelve un lector de códigos.
 * Se mantienen separadas del motor (zxing/cámara) para poder probarlas
 * sin navegador ni WebAssembly.
 */

/** Limpia controles, saltos de línea y espacios de los extremos del valor leído. */
export function normalizeScannedCode(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
}

/**
 * Variantes equivalentes de un código.
 * Un UPC-A (12 dígitos) es el mismo símbolo que un EAN-13 con 0 inicial y
 * los lectores devuelven una u otra forma según el equipo.
 */
export function barcodeVariants(code: string): string[] {
  const base = normalizeScannedCode(code);
  if (!base) return [];
  const variants = new Set<string>([base, base.toLowerCase()]);
  if (/^\d+$/.test(base)) {
    variants.add(base);
    if (base.length === 13 && base.startsWith('0')) variants.add(base.slice(1));
    if (base.length === 12) variants.add(`0${base}`);
  }
  return Array.from(variants);
}

/**
 * ¿El código leído corresponde a alguno de los valores guardados del producto
 * (código de barras, SKU u otro identificador)? Compara el valor completo,
 * nunca una parte, para no confundir 123 con 1234.
 */
export function codeMatches(
  code: string,
  candidates: Array<string | null | undefined>
): boolean {
  const variants = new Set(barcodeVariants(code).map((value) => value.toLowerCase()));
  if (variants.size === 0) return false;
  return candidates.some((candidate) => {
    const value = normalizeScannedCode(candidate).toLowerCase();
    return value !== '' && variants.has(value);
  });
}
