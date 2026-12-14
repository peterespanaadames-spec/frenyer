/**
 * Unidades de medida fraccionadas (peso, volumen y longitud).
 *
 * El inventario guarda las cantidades en su unidad mínima entera:
 * gramos para PESO, mililitros para VOLUMEN, milímetros para LONGITUD y
 * unidades para UNIDAD. El precio base sigue siendo el de la unidad mayor
 * (1 kg, 1 L, 1 m o 1 unidad).
 */

export type MeasureType = 'UNIDAD' | 'PESO' | 'VOLUMEN' | 'LONGITUD';

/** Cuántas unidades mínimas tiene una unidad mayor (1 kg = 1000 g, 1 L = 1000 ml, 1 m = 1000 mm). */
export const BASE_PER_UNIT: Record<MeasureType, number> = {
  UNIDAD: 1,
  PESO: 1000,
  VOLUMEN: 1000,
  LONGITUD: 1000
};

export const MEASURE_UNITS: Record<MeasureType, { major: string; minor: string; majorName: string }> = {
  UNIDAD: { major: 'unidad', minor: '', majorName: 'unidad' },
  PESO: { major: 'kg', minor: 'g', majorName: 'kilogramo' },
  VOLUMEN: { major: 'L', minor: 'ml', majorName: 'litro' },
  LONGITUD: { major: 'm', minor: 'mm', majorName: 'metro' }
};

/** Acepta el valor tal como venga de la base («PESO», «peso», «WEIGHT»). */
export function normalizeMeasureType(value?: string | null): MeasureType {
  const raw = String(value ?? '').trim().toUpperCase();
  if (raw === 'PESO' || raw === 'WEIGHT' || raw === 'MASA') return 'PESO';
  if (raw === 'VOLUMEN' || raw === 'VOLUME' || raw === 'LIQUIDO') return 'VOLUMEN';
  if (raw === 'LONGITUD' || raw === 'LENGTH' || raw === 'LARGO') return 'LONGITUD';
  return 'UNIDAD';
}

/**
 * Deduce el tipo a partir del texto libre de la unidad del producto.
 * Reconoce kilogramos/gramos, litros/mililitros y metros.
 */
export function inferMeasureType(unit?: string | null): MeasureType {
  const normalized = String(unit ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  if (['kg', 'kilo', 'kilos', 'kilogramo', 'kilogramos', 'g', 'gr', 'gramo', 'gramos'].includes(normalized)) {
    return 'PESO';
  }
  if (['l', 'lt', 'litro', 'litros', 'ml', 'mililitro', 'mililitros'].includes(normalized)) {
    return 'VOLUMEN';
  }
  if (['m', 'mt', 'mts', 'metro', 'metros'].includes(normalized)) {
    return 'LONGITUD';
  }
  return 'UNIDAD';
}

/** Convierte una cantidad en unidad mayor (1,25 kg) a la unidad mínima entera (1250 g). */
export function toBaseUnits(quantity: number, type: MeasureType): number {
  const value = Number(quantity);
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * BASE_PER_UNIT[type]);
}

/** Convierte la unidad mínima entera (1250 g) a la unidad mayor (1,25 kg). */
export function fromBaseUnits(base: number, type: MeasureType): number {
  const value = Number(base);
  if (!Number.isFinite(value)) return 0;
  if (type === 'UNIDAD') return Math.round(value);
  return Math.round((value / BASE_PER_UNIT[type]) * 1000) / 1000;
}

/** Separa la cantidad mínima en su parte mayor y su resto (500600 -> 500 kg + 600 g). */
export function splitBaseUnits(base: number, type: MeasureType): { major: number; minor: number } {
  const value = Math.abs(Math.round(Number(base) || 0));
  if (type === 'UNIDAD') return { major: value, minor: 0 };
  const perUnit = BASE_PER_UNIT[type];
  return { major: Math.floor(value / perUnit), minor: value % perUnit };
}

/** Texto legible: 500600 -> «500 kg 600 g»; 1500 ml -> «1 L 500 ml». */
export function formatBaseQuantity(base: number, type: MeasureType, options?: { short?: boolean }): string {
  const rounded = Math.round(Number(base) || 0);
  const sign = rounded < 0 ? '-' : '';
  const { major, minor } = splitBaseUnits(rounded, type);

  if (type === 'UNIDAD') {
    const count = Math.abs(rounded);
    if (options?.short) return `${sign}${count}`;
    return `${sign}${count} ${count === 1 ? 'unidad' : 'unidades'}`;
  }

  const { major: majorUnit, minor: minorUnit } = MEASURE_UNITS[type];
  const parts: string[] = [];
  if (major > 0) parts.push(`${major} ${majorUnit}`);
  if (minor > 0) parts.push(`${minor} ${minorUnit}`);
  if (parts.length === 0) return `${sign}0 ${minorUnit}`;
  return `${sign}${parts.join(' ')}`;
}

/** Texto para un campo editable: 1250 g -> «1.25» kg. */
export function baseToDecimalText(base: number, type: MeasureType): string {
  if (type === 'UNIDAD') return String(Math.round(Number(base) || 0));
  const value = Math.round(Number(base) || 0) / BASE_PER_UNIT[type];
  return value
    .toFixed(3)
    .replace(/\.?0+$/, '')
    .replace(/^$/, '0');
}

/** Lee un número escrito con coma o punto decimal («1,25» o «1.25»). */
export function parseDecimal(raw: string): number | null {
  const cleaned = String(raw ?? '').replace(/\s/g, '').replace(/[^\d.,]/g, '');
  if (!cleaned) return null;
  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  let normalized = cleaned;
  if (lastComma > -1 && lastDot > -1) {
    normalized =
      lastComma > lastDot
        ? cleaned.replace(/\./g, '').replace(',', '.')
        : cleaned.replace(/,/g, '');
  } else if (lastComma > -1) {
    normalized = cleaned.replace(',', '.');
  }
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

/**
 * Interpreta lo que escribe el cajero y devuelve la unidad mínima entera.
 * Acepta «1.250», «1,25 kg», «1 kg 250 g», «250 g», «2 L 300 ml»,
 * «2 m 350 mm» o «500 mm». Un número solo se entiende en la unidad mayor
 * (kg, L o m), igual que el POS.
 */
export function parseQuantityToBase(text: string, type: MeasureType): number | null {
  const raw = String(text ?? '').trim();
  if (!raw) return null;

  if (type === 'UNIDAD') {
    const value = parseDecimal(raw.replace(/(unidad(es)?|unds?|uds?|u)\b/gi, ''));
    return value === null ? null : Math.round(value);
  }

  const normalized = raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  const { major: majorUnit, minor: minorUnit } = MEASURE_UNITS[type];
  const majorPattern = majorUnit.toLowerCase();
  const minorPattern = minorUnit.toLowerCase();

  // «1 kg 250 g» o «2 L 300 ml»
  const combined = normalized.match(
    new RegExp(`^([\\d.,]+)\\s*${majorPattern}\\s+([\\d.,]+)\\s*${minorPattern}$`)
  );
  if (combined) {
    const major = parseDecimal(combined[1]);
    const minor = parseDecimal(combined[2]);
    if (major === null || minor === null) return null;
    return Math.round(major * BASE_PER_UNIT[type] + minor);
  }

  // «1,25 kg», «250 g», «1.5 L» o «500 ml»
  const single = normalized.match(
    new RegExp(`^([\\d.,]+)\\s*(${minorPattern}|${majorPattern})$`)
  );
  if (single) {
    const value = parseDecimal(single[1]);
    if (value === null) return null;
    return single[2] === minorPattern
      ? Math.round(value)
      : Math.round(value * BASE_PER_UNIT[type]);
  }

  // Un número solo: se interpreta en la unidad mayor.
  const plain = parseDecimal(normalized);
  return plain === null ? null : Math.round(plain * BASE_PER_UNIT[type]);
}
