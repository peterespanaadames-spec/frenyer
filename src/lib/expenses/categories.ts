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

export type ExpenseCategoryType = 'FIJO' | 'VARIABLE';

/** Rubro con su clasificación (null cuando viene de un registro antiguo sin tipo). */
export interface ExpenseCategoryOption {
  name: string;
  type: ExpenseCategoryType | null;
}

/** Rubros que corresponden a un tipo de gasto ('FIJO' | 'VARIABLE'). */
export function categoriesForExpenseType(type: string): readonly string[] {
  return type === 'VARIABLE' ? VARIABLE_EXPENSE_CATEGORIES : FIXED_EXPENSE_CATEGORIES;
}

/** Deduce el tipo de un rubro por su nombre (catálogo canónico). */
export function inferExpenseCategoryType(name: string): ExpenseCategoryType | null {
  const clean = (name || '').trim();
  if (!clean) return null;
  if ((FIXED_EXPENSE_CATEGORIES as readonly string[]).includes(clean)) return 'FIJO';
  if ((VARIABLE_EXPENSE_CATEGORIES as readonly string[]).includes(clean)) return 'VARIABLE';
  return null;
}

/** Une listas de rubros sin duplicar por nombre (conserva el primer tipo no nulo). */
export function mergeExpenseCategoryOptions(
  ...groups: ExpenseCategoryOption[][]
): ExpenseCategoryOption[] {
  const map = new Map<string, ExpenseCategoryOption>();
  for (const group of groups) {
    for (const item of group) {
      const name = (item?.name || '').trim();
      if (!name) continue;
      const key = name.toLowerCase();
      const prev = map.get(key);
      if (!prev) {
        map.set(key, { name, type: item.type || null });
      } else if (!prev.type && item.type) {
        map.set(key, { name: prev.name, type: item.type });
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
}
