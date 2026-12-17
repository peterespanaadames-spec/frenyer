/**
 * Aritmética compartida de totales de venta.
 *
 * El servidor revalida cada línea como cantidad × precio unitario redondeado a
 * 2 decimales y compara la suma contra el subtotal declarado. Caja y Móvil 2
 * usan esta misma función para no discrepar por céntimos flotantes.
 */

const round2 = (value: number): number => Math.round((Number(value) || 0) * 100) / 100;

export interface SaleTotalLine {
  quantity: number;
  unitPriceUsd: number;
}

/** Subtotal en USD con la misma base que valida el servidor. */
export function saleSubtotalFor(lines: SaleTotalLine[]): number {
  return round2(
    (lines || []).reduce(
      (sum, line) => sum + (Number(line.quantity) || 0) * round2(line.unitPriceUsd),
      0
    )
  );
}
