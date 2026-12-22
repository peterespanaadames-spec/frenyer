import { describe, expect, it } from 'vitest';
import { validateRecoveryPassword } from './recovery';

describe('recuperación de clave: reglas de la nueva contraseña', () => {
  it('acepta una clave de 8 o más con letras y números', () => {
    expect(validateRecoveryPassword('Clave1234')).toBeNull();
    expect(validateRecoveryPassword('a1'.repeat(10))).toBeNull();
  });

  it('rechaza claves vacías o cortas', () => {
    expect(validateRecoveryPassword('')).toBe('Ingresa tu nueva contraseña.');
    expect(validateRecoveryPassword('Ab1')).toContain('8 caracteres');
  });

  it('rechaza claves sin letra o sin número', () => {
    expect(validateRecoveryPassword('12345678')).toContain('letra y un número');
    expect(validateRecoveryPassword('sololetras')).toContain('letra y un número');
  });

  it('rechaza claves de más de 72 caracteres', () => {
    expect(validateRecoveryPassword(`Aa1${'x'.repeat(70)}`)).toContain('72 caracteres');
  });
});
