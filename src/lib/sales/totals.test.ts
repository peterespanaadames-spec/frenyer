import { describe, expect, it } from 'vitest';
import { saleSubtotalFor } from './totals';

describe('saleSubtotalFor', () => {
  it('suma cantidad × precio unitario', () => {
    expect(
      saleSubtotalFor([
        { quantity: 4, unitPriceUsd: 0.39 },
        { quantity: 1, unitPriceUsd: 0.37 },
        { quantity: 11, unitPriceUsd: 0.11 }
      ])
    ).toBe(3.14);
  });

  it('usa el precio unitario redondeado a 2 decimales, como el servidor', () => {
    // 11 × 0.1073 se guarda como 11 × 0.11 = 1.21, no 1.18.
    expect(saleSubtotalFor([{ quantity: 11, unitPriceUsd: 0.1073 }])).toBe(1.21);
  });

  it('redondea una sola vez al final para no desviarse por línea', () => {
    const lines = Array.from({ length: 3 }, () => ({ quantity: 1, unitPriceUsd: 0.335 }));
    expect(saleSubtotalFor(lines)).toBe(1.02);
  });

  it('devuelve 0 sin líneas', () => {
    expect(saleSubtotalFor([])).toBe(0);
  });
});
