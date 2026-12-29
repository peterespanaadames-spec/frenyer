import { describe, expect, it } from 'vitest';
import { getProductThumbnailUrl, handleProductImageError } from './productImages';

describe('getProductThumbnailUrl', () => {
  it('convierte una URL pública de Supabase Storage en miniatura renderizada', () => {
    const original =
      'https://proyecto.supabase.co/storage/v1/object/public/product-images/tenants/org/products/id/foto.webp';
    expect(getProductThumbnailUrl(original, 160)).toBe(
      'https://proyecto.supabase.co/storage/v1/render/image/public/product-images/tenants/org/products/id/foto.webp?width=160&height=160&resize=cover&quality=75'
    );
  });

  it('conserva las URL locales y los valores vacíos', () => {
    expect(getProductThumbnailUrl('/api/public/product-images/tenants/org/products/id/foto.webp', 320)).toBe(
      '/api/public/product-images/tenants/org/products/id/foto.webp'
    );
    expect(getProductThumbnailUrl('', 320)).toBeUndefined();
    expect(getProductThumbnailUrl(null, 320)).toBeUndefined();
  });
});

describe('handleProductImageError', () => {
  it('cae a la imagen original una sola vez', () => {
    const attributes: Record<string, string> = {
      src: 'https://cdn/render/image/public/x.webp?width=160'
    };
    const image = {
      get src() {
        return attributes.src;
      },
      set src(value: string) {
        attributes.src = value;
      },
      getAttribute: (name: string) => attributes[name] ?? null
    };
    const event = { currentTarget: image as unknown as HTMLImageElement };

    handleProductImageError(event, 'https://cdn/object/public/x.webp');
    expect(attributes.src).toBe('https://cdn/object/public/x.webp');

    handleProductImageError(event, 'https://cdn/object/public/x.webp');
    expect(attributes.src).toBe('https://cdn/object/public/x.webp');
  });
});
