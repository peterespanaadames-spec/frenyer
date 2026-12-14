import { describe, expect, it } from 'vitest';
import {
  baseToDecimalText,
  formatBaseQuantity,
  fromBaseUnits,
  inferMeasureType,
  normalizeMeasureType,
  parseQuantityToBase,
  splitBaseUnits,
  toBaseUnits
} from './measure';

describe('measure: tipo de medida', () => {
  it('reconoce peso, volumen y longitud desde la unidad del producto', () => {
    expect(inferMeasureType('Kilogramo')).toBe('PESO');
    expect(inferMeasureType('kg')).toBe('PESO');
    expect(inferMeasureType('Gramos')).toBe('PESO');
    expect(inferMeasureType('Litro')).toBe('VOLUMEN');
    expect(inferMeasureType('ml')).toBe('VOLUMEN');
    expect(inferMeasureType('Metro')).toBe('LONGITUD');
    expect(inferMeasureType('mts')).toBe('LONGITUD');
    expect(inferMeasureType('Unidad')).toBe('UNIDAD');
    expect(inferMeasureType(null)).toBe('UNIDAD');
  });

  it('normaliza el tipo guardado en la base', () => {
    expect(normalizeMeasureType('peso')).toBe('PESO');
    expect(normalizeMeasureType('VOLUMEN')).toBe('VOLUMEN');
    expect(normalizeMeasureType('longitud')).toBe('LONGITUD');
    expect(normalizeMeasureType('')).toBe('UNIDAD');
  });
});

describe('measure: conversión a unidad mínima', () => {
  it('convierte kilos a gramos, litros a mililitros y metros a milímetros', () => {
    expect(toBaseUnits(1.25, 'PESO')).toBe(1250);
    expect(toBaseUnits(0.5, 'PESO')).toBe(500);
    expect(toBaseUnits(2.3, 'VOLUMEN')).toBe(2300);
    expect(toBaseUnits(2.75, 'LONGITUD')).toBe(2750);
    expect(toBaseUnits(3, 'UNIDAD')).toBe(3);
  });

  it('vuelve de la unidad mínima a la mayor', () => {
    expect(fromBaseUnits(1250, 'PESO')).toBe(1.25);
    expect(fromBaseUnits(500, 'PESO')).toBe(0.5);
    expect(fromBaseUnits(2300, 'VOLUMEN')).toBe(2.3);
    expect(fromBaseUnits(2750, 'LONGITUD')).toBe(2.75);
    expect(fromBaseUnits(3, 'UNIDAD')).toBe(3);
  });

  it('separa la parte mayor y el resto', () => {
    expect(splitBaseUnits(500600, 'PESO')).toEqual({ major: 500, minor: 600 });
    expect(splitBaseUnits(1500, 'VOLUMEN')).toEqual({ major: 1, minor: 500 });
    expect(splitBaseUnits(2750, 'LONGITUD')).toEqual({ major: 2, minor: 750 });
    expect(splitBaseUnits(7, 'UNIDAD')).toEqual({ major: 7, minor: 0 });
  });
});

describe('measure: texto legible', () => {
  it('formatea gramos y mililitros', () => {
    expect(formatBaseQuantity(500600, 'PESO')).toBe('500 kg 600 g');
    expect(formatBaseQuantity(500000, 'PESO')).toBe('500 kg');
    expect(formatBaseQuantity(600, 'PESO')).toBe('600 g');
    expect(formatBaseQuantity(0, 'PESO')).toBe('0 g');
    expect(formatBaseQuantity(1500, 'VOLUMEN')).toBe('1 L 500 ml');
    expect(formatBaseQuantity(2300, 'VOLUMEN')).toBe('2 L 300 ml');
  });

  it('formatea metros y milímetros', () => {
    expect(formatBaseQuantity(2750, 'LONGITUD')).toBe('2 m 750 mm');
    expect(formatBaseQuantity(500, 'LONGITUD')).toBe('500 mm');
    expect(formatBaseQuantity(0, 'LONGITUD')).toBe('0 mm');
  });

  it('formatea unidades enteras', () => {
    expect(formatBaseQuantity(1, 'UNIDAD')).toBe('1 unidad');
    expect(formatBaseQuantity(3, 'UNIDAD')).toBe('3 unidades');
    expect(formatBaseQuantity(3, 'UNIDAD', { short: true })).toBe('3');
  });

  it('conserva el signo de los movimientos de salida', () => {
    expect(formatBaseQuantity(-1500, 'PESO')).toBe('-1 kg 500 g');
  });
});

describe('measure: lectura de lo que escribe el cajero', () => {
  it('interpreta decimales con punto o coma', () => {
    expect(parseQuantityToBase('1.250', 'PESO')).toBe(1250);
    expect(parseQuantityToBase('1,250', 'PESO')).toBe(1250);
    expect(parseQuantityToBase('0,5', 'PESO')).toBe(500);
    expect(parseQuantityToBase('2.3', 'VOLUMEN')).toBe(2300);
  });

  it('interpreta unidades explícitas, kilos/gramos y metros/milímetros', () => {
    expect(parseQuantityToBase('250 g', 'PESO')).toBe(250);
    expect(parseQuantityToBase('1 kg 250 g', 'PESO')).toBe(1250);
    expect(parseQuantityToBase('2 L 300 ml', 'VOLUMEN')).toBe(2300);
    expect(parseQuantityToBase('500 ml', 'VOLUMEN')).toBe(500);
    expect(parseQuantityToBase('2 m 350 mm', 'LONGITUD')).toBe(2350);
    expect(parseQuantityToBase('750 mm', 'LONGITUD')).toBe(750);
    expect(parseQuantityToBase('1.250', 'LONGITUD')).toBe(1250);
  });

  it('rechaza lo que no es un número', () => {
    expect(parseQuantityToBase('', 'PESO')).toBeNull();
    expect(parseQuantityToBase('abc', 'PESO')).toBeNull();
  });

  it('prepara el texto del campo decimal', () => {
    expect(baseToDecimalText(1250, 'PESO')).toBe('1.25');
    expect(baseToDecimalText(1000, 'PESO')).toBe('1');
    expect(baseToDecimalText(500, 'VOLUMEN')).toBe('0.5');
    expect(baseToDecimalText(2750, 'LONGITUD')).toBe('2.75');
    expect(baseToDecimalText(3, 'UNIDAD')).toBe('3');
  });
});
