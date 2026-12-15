import { describe, expect, it } from 'vitest';
import { barcodeVariants, codeMatches, normalizeScannedCode } from './codeMatching';

describe('normalizeScannedCode', () => {
  it('quita controles, saltos de línea y espacios de los extremos', () => {
    expect(normalizeScannedCode(' 7591234567890\n')).toBe('7591234567890');
    expect(normalizeScannedCode('\r\n0012345678905\t')).toBe('0012345678905');
    expect(normalizeScannedCode('')).toBe('');
    expect(normalizeScannedCode(null)).toBe('');
  });
});

describe('barcodeVariants', () => {
  it('equipara UPC-A de 12 dígitos con EAN-13 de 0 inicial', () => {
    expect(barcodeVariants('012345678905')).toContain('0012345678905');
    expect(barcodeVariants('0012345678905')).toContain('012345678905');
  });

  it('conserva el valor original y su forma en minúsculas', () => {
    expect(barcodeVariants('ABC-123')).toEqual(expect.arrayContaining(['ABC-123', 'abc-123']));
  });

  it('devuelve vacío cuando no hay código', () => {
    expect(barcodeVariants('   ')).toEqual([]);
  });
});

describe('codeMatches', () => {
  it('encuentra el producto por código de barras exacto', () => {
    expect(codeMatches('7591234567890', ['7591234567890'])).toBe(true);
    expect(codeMatches('7591234567890', ['7591234567891'])).toBe(false);
  });

  it('no confunde un código con una parte de otro', () => {
    expect(codeMatches('123', ['1234'])).toBe(false);
    expect(codeMatches('1234', ['123'])).toBe(false);
  });

  it('ignora mayúsculas y espacios del SKU guardado', () => {
    expect(codeMatches('har-1', [' HAR-1 '])).toBe(true);
  });

  it('acepta el UPC-A guardado cuando el lector devuelve EAN-13', () => {
    expect(codeMatches('0012345678905', ['012345678905'])).toBe(true);
  });

  it('devuelve falso sin candidatos o con código vacío', () => {
    expect(codeMatches('123', [])).toBe(false);
    expect(codeMatches('', ['123'])).toBe(false);
  });
});
