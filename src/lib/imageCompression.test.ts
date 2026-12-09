import { describe, expect, it } from 'vitest';
import {
  fitWithinMaxDimension,
  formatBytes,
  isAllowedProductImageType,
  normalizeProductImageMime,
  productImageMimeFromName
} from './imageCompression';

describe('fitWithinMaxDimension', () => {
  it('no amplía imágenes más pequeñas que el máximo', () => {
    expect(fitWithinMaxDimension(400, 300, 800)).toEqual({ width: 400, height: 300 });
  });

  it('reduce una imagen horizontal conservando el aspecto', () => {
    expect(fitWithinMaxDimension(1600, 900, 800)).toEqual({ width: 800, height: 450 });
  });

  it('reduce una imagen vertical conservando el aspecto', () => {
    expect(fitWithinMaxDimension(900, 1600, 800)).toEqual({ width: 450, height: 800 });
  });

  it('reduce una imagen cuadrada a 800×800', () => {
    expect(fitWithinMaxDimension(2000, 2000, 800)).toEqual({ width: 800, height: 800 });
  });

  it('devuelve ceros para dimensiones inválidas', () => {
    expect(fitWithinMaxDimension(0, 100, 800)).toEqual({ width: 0, height: 0 });
    expect(fitWithinMaxDimension(100, 0, 800)).toEqual({ width: 0, height: 0 });
  });
});

describe('normalizeProductImageMime', () => {
  it('acepta los formatos permitidos', () => {
    expect(normalizeProductImageMime('image/jpeg')).toBe('image/jpeg');
    expect(normalizeProductImageMime('image/png')).toBe('image/png');
    expect(normalizeProductImageMime('image/webp')).toBe('image/webp');
    expect(normalizeProductImageMime('image/heic')).toBe('image/heic');
    expect(normalizeProductImageMime('image/heif')).toBe('image/heif');
  });

  it('normaliza jpg a jpeg y las secuencias HEIC/HEIF', () => {
    expect(normalizeProductImageMime('image/jpg')).toBe('image/jpeg');
    expect(normalizeProductImageMime('image/heic-sequence')).toBe('image/heic');
    expect(normalizeProductImageMime('image/heif-sequence')).toBe('image/heif');
  });

  it('rechaza formatos que no son imagen o no están permitidos', () => {
    expect(normalizeProductImageMime('image/gif')).toBeNull();
    expect(normalizeProductImageMime('application/pdf')).toBeNull();
    expect(normalizeProductImageMime('')).toBeNull();
    expect(isAllowedProductImageType('image/svg+xml')).toBe(false);
  });
});

describe('productImageMimeFromName', () => {
  it('deduce el tipo por extensión', () => {
    expect(productImageMimeFromName('foto.JPG')).toBe('image/jpeg');
    expect(productImageMimeFromName('foto.webp')).toBe('image/webp');
    expect(productImageMimeFromName('foto.heic')).toBe('image/heic');
    expect(productImageMimeFromName('factura.pdf')).toBeNull();
  });
});

describe('formatBytes', () => {
  it('muestra bytes, KB y MB de forma legible', () => {
    expect(formatBytes(0)).toBe('0 KB');
    expect(formatBytes(820)).toBe('820 B');
    expect(formatBytes(48 * 1024)).toBe('48.0 KB');
    expect(formatBytes(200 * 1024)).toBe('200 KB');
    expect(formatBytes(1.5 * 1024 * 1024)).toBe('1.50 MB');
  });
});
