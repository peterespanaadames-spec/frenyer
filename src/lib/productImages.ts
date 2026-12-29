/**
 * Resolución de miniaturas de producto.
 *
 * Las imágenes subidas a Supabase Storage se sirven mediante el endpoint de
 * transformación (`render/image`) en tamaños ligeros (160–320 px) para listas,
 * carrito y catálogo. Si el proyecto no tiene transformaciones habilitadas o
 * la URL es local, el <img> cae automáticamente a la imagen original mediante
 * `handleProductImageError`.
 */
const SUPABASE_OBJECT_MARKER = '/storage/v1/object/public/';

export type ProductThumbSize = 160 | 320;

export function getProductThumbnailUrl(
  url: string | null | undefined,
  size: ProductThumbSize = 320
): string | undefined {
  if (!url) return undefined;
  const source = String(url).trim();
  if (!source) return undefined;
  // Las URL locales, data: y blob: se sirven tal cual.
  if (!/^https?:\/\//i.test(source)) return source;

  const markerIndex = source.indexOf(SUPABASE_OBJECT_MARKER);
  if (markerIndex === -1) return source;

  const origin = source.slice(0, markerIndex);
  const rest = source.slice(markerIndex + SUPABASE_OBJECT_MARKER.length);
  const separator = rest.includes('?') ? '&' : '?';
  return `${origin}/storage/v1/render/image/public/${rest}${separator}width=${size}&height=${size}&resize=cover&quality=75`;
}

/** Si la miniatura falla, intenta una sola vez la imagen original. */
export function handleProductImageError(
  event: { currentTarget: HTMLImageElement },
  fallbackUrl?: string | null
): void {
  const image = event.currentTarget;
  if (!fallbackUrl) return;
  if (image.getAttribute('src') === fallbackUrl) return;
  image.src = fallbackUrl;
}
