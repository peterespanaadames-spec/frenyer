/**
 * Compresión de imágenes de producto en el navegador.
 *
 * - Convierte a WebP (con respaldo a JPEG si el navegador no sabe codificar WebP).
 * - Reduce manteniendo el aspecto a 800 px de lado máximo, sin ampliar.
 * - Empieza en calidad 0.80 y baja de 0.05 en 0.05 hasta 0.50 hasta bajar de 250 KB;
 *   si aún no alcanza, reduce además las dimensiones en pasos del 85 %.
 */

export const PRODUCT_IMAGE_MAX_INPUT_BYTES = 5 * 1024 * 1024; // 5 MB
export const PRODUCT_IMAGE_MAX_DIMENSION = 800;
export const PRODUCT_IMAGE_TARGET_BYTES = 250 * 1024; // 250 KB
export const PRODUCT_IMAGE_INITIAL_QUALITY = 0.8;
export const PRODUCT_IMAGE_MIN_QUALITY = 0.5;

export type ProductImageMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/heic' | 'image/heif';

const ACCEPTED_MIME = new Set<string>([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'image/heic-sequence',
  'image/heif-sequence'
]);

/** Normaliza el tipo MIME (jpg → jpeg, heic-sequence → heic). Devuelve null si no se acepta. */
export function normalizeProductImageMime(type: string | null | undefined): ProductImageMime | null {
  const mime = String(type || '').trim().toLowerCase();
  if (!mime || !ACCEPTED_MIME.has(mime)) return null;
  if (mime === 'image/jpg') return 'image/jpeg';
  if (mime.startsWith('image/heic')) return 'image/heic';
  if (mime.startsWith('image/heif')) return 'image/heif';
  return mime as ProductImageMime;
}

/** Tipo MIME por extensión, para archivos que el sistema no tipa (p. ej. HEIC). */
export function productImageMimeFromName(name: string | null | undefined): ProductImageMime | null {
  const ext = String(name || '').toLowerCase().split('.').pop();
  switch (ext) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
    case 'heic':
      return 'image/heic';
    case 'heif':
      return 'image/heif';
    default:
      return null;
  }
}

/** ¿El archivo es una imagen aceptada por el campo de foto de producto? */
export function isAllowedProductImageType(type: string | null | undefined): boolean {
  return normalizeProductImageMime(type) !== null;
}

/**
 * Encaja la imagen dentro de `max` sin ampliarla y conservando el aspecto.
 * Una imagen de 400×300 queda igual; una de 1600×900 pasa a 800×450.
 */
export function fitWithinMaxDimension(
  width: number,
  height: number,
  max: number = PRODUCT_IMAGE_MAX_DIMENSION
): { width: number; height: number } {
  const safeWidth = Math.max(0, Math.round(Number(width) || 0));
  const safeHeight = Math.max(0, Math.round(Number(height) || 0));
  if (!safeWidth || !safeHeight || max <= 0) return { width: 0, height: 0 };
  const scale = Math.min(1, max / Math.max(safeWidth, safeHeight));
  return {
    width: Math.max(1, Math.round(safeWidth * scale)),
    height: Math.max(1, Math.round(safeHeight * scale))
  };
}

/** Texto legible de un tamaño en bytes: «820 B», «48.3 KB», «1.2 MB». */
export function formatBytes(bytes: number): string {
  const value = Number(bytes) || 0;
  if (value <= 0) return '0 KB';
  if (value < 1024) return `${Math.round(value)} B`;
  const kb = value / 1024;
  if (kb < 1024) return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

export interface CompressedProductImage {
  blob: Blob;
  /** Vista previa inmediata lista para mostrar en el formulario. */
  dataUrl: string;
  mimeType: 'image/webp' | 'image/jpeg';
  width: number;
  height: number;
  bytes: number;
}

interface DecodedImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  dispose: () => void;
}

async function decodeImage(file: File): Promise<DecodedImage> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        dispose: () => bitmap.close()
      };
    } catch {
      // El navegador no pudo decodificar (p. ej. HEIC): se intenta con <img>.
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('No se pudo leer la imagen.'));
      img.src = objectUrl;
    });
    return {
      source: image,
      width: image.naturalWidth || image.width,
      height: image.naturalHeight || image.height,
      dispose: () => URL.revokeObjectURL(objectUrl)
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('No se pudo codificar la imagen.'))),
      mimeType,
      quality
    );
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('No se pudo generar la vista previa.'));
    reader.readAsDataURL(blob);
  });
}

let webpEncoderSupported: boolean | null = null;

function supportsWebPEncoding(canvas: HTMLCanvasElement): boolean {
  if (webpEncoderSupported !== null) return webpEncoderSupported;
  try {
    webpEncoderSupported = canvas.toDataURL('image/webp').startsWith('data:image/webp');
  } catch {
    webpEncoderSupported = false;
  }
  return webpEncoderSupported;
}

/**
 * Comprime la imagen antes de subirla. Lanza un Error con mensaje en español
 * si el formato no es válido, supera 5 MB o el navegador no puede decodificarla.
 */
export async function compressProductImage(file: File): Promise<CompressedProductImage> {
  const mime = normalizeProductImageMime(file.type) || productImageMimeFromName(file.name);
  if (!mime) {
    throw new Error('Formato no soportado. Usa JPG, PNG, WEBP o HEIC/HEIF.');
  }
  if (file.size > PRODUCT_IMAGE_MAX_INPUT_BYTES) {
    throw new Error(`La imagen pesa ${formatBytes(file.size)} y el máximo es 5 MB.`);
  }
  if (file.size === 0) {
    throw new Error('El archivo de imagen está vacío.');
  }

  const decoded = await decodeImage(file);
  try {
    const initial = fitWithinMaxDimension(decoded.width, decoded.height, PRODUCT_IMAGE_MAX_DIMENSION);
    if (!initial.width || !initial.height) {
      throw new Error('La imagen no tiene dimensiones válidas.');
    }

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('El navegador no permite procesar imágenes.');

    const mimeType: 'image/webp' | 'image/jpeg' = supportsWebPEncoding(canvas) ? 'image/webp' : 'image/jpeg';

    let width = initial.width;
    let height = initial.height;
    const render = (w: number, h: number) => {
      canvas.width = w;
      canvas.height = h;
      if (mimeType === 'image/jpeg') {
        // JPEG no admite transparencia: el fondo transparente se vería negro.
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
      } else {
        ctx.clearRect(0, 0, w, h);
      }
      ctx.drawImage(decoded.source, 0, 0, w, h);
    };

    render(width, height);

    // 1) Ajustar la calidad hasta bajar del límite objetivo.
    let quality = PRODUCT_IMAGE_INITIAL_QUALITY;
    let blob = await canvasToBlob(canvas, mimeType, quality);
    while (blob.size > PRODUCT_IMAGE_TARGET_BYTES && quality > PRODUCT_IMAGE_MIN_QUALITY) {
      quality = Math.round((quality - 0.05) * 100) / 100;
      blob = await canvasToBlob(canvas, mimeType, quality);
    }

    // 2) Si aún pesa demasiado, reducir dimensiones manteniendo el aspecto.
    let rounds = 0;
    while (blob.size > PRODUCT_IMAGE_TARGET_BYTES && Math.max(width, height) > 160 && rounds < 8) {
      rounds += 1;
      width = Math.max(1, Math.round(width * 0.85));
      height = Math.max(1, Math.round(height * 0.85));
      render(width, height);
      blob = await canvasToBlob(canvas, mimeType, Math.max(PRODUCT_IMAGE_MIN_QUALITY, 0.7));
    }

    const dataUrl = await blobToDataUrl(blob);
    return { blob, dataUrl, mimeType, width, height, bytes: blob.size };
  } finally {
    decoded.dispose();
  }
}
