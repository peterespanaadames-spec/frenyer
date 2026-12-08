/**
 * Clasificación contable de los gastos.
 *
 * Cada tipo tiene sus propios rubros y no se mezclan:
 *  - FIJO: gastos recurrentes que se pagan todos los meses o por periodo
 *    (alquiler, nómina base, servicios básicos, seguros, patente y permisos).
 *  - VARIABLE: gastos puntuales que dependen de la operación
 *    (comisiones, fletes, reparaciones, consumibles, combustibles).
 */

export const FIXED_EXPENSE_CATEGORIES = [
  'Alquiler',
  'Nómina base',
  'Luz eléctrica',
  'Agua',
  'Internet / teléfono',
  'Suscripciones / software',
  'Seguros',
  'Patente y permisos'
] as const;

export const VARIABLE_EXPENSE_CATEGORIES = [
  'Comisiones por venta',
  'Fletes / envíos',
  'Mantenimiento o reparaciones puntuales',
  'Consumibles no ligados a receta',
  'Combustibles'
] as const;

/** Todos los rubros válidos, para filtros y valores por defecto. */
export const ALL_EXPENSE_CATEGORIES: string[] = [
  ...FIXED_EXPENSE_CATEGORIES,
  ...VARIABLE_EXPENSE_CATEGORIES
];

/** Rubros que corresponden a un tipo de gasto ('FIJO' | 'VARIABLE'). */
export function categoriesForExpenseType(type: string): readonly string[] {
  return type === 'VARIABLE' ? VARIABLE_EXPENSE_CATEGORIES : FIXED_EXPENSE_CATEGORIES;
}
