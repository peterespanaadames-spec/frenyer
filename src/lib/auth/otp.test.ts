import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  normalizeOtpCode,
  requestLoginCode,
  validateOtpCode,
  validateOtpEmail
} from './otp';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('acceso con código OTP', () => {
  it('normaliza el código a dígitos y lo limita a 10 posiciones', () => {
    expect(normalizeOtpCode('12a34-5678')).toBe('12345678');
    expect(normalizeOtpCode(' 00 11 22 ')).toBe('001122');
    expect(normalizeOtpCode('123456789012')).toBe('1234567890');
  });

  it('valida correo obligatorio y con formato', () => {
    expect(validateOtpEmail('')).toBe('Ingresa tu correo electrónico.');
    expect(validateOtpEmail('sin-arroba')).toContain('válido');
    expect(validateOtpEmail('admin@tunegocio.com')).toBeNull();
  });

  it('exige entre 6 y 10 dígitos en el código', () => {
    expect(validateOtpCode('')).toContain('Ingresa el código');
    expect(validateOtpCode('12345')).toContain('incompleto');
    expect(validateOtpCode('12a456')).toContain('incompleto');
    expect(validateOtpCode('12a4567')).toBeNull();
    expect(validateOtpCode('123456')).toBeNull();
    expect(validateOtpCode('12345678')).toBeNull();
    expect(validateOtpCode('1234567890')).toBeNull();
    expect(validateOtpCode('12345678901')).toBeNull();
  });

  it('solicita el código al endpoint correcto y devuelve el mensaje genérico', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: { message: 'Si el correo está registrado, te enviamos un código de acceso.' }
      })
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(requestLoginCode(' Admin@Negocio.com ')).resolves.toContain('código de acceso');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/auth/otp/request');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ email: 'Admin@Negocio.com' });
  });

  it('propaga el error del servidor al solicitar el código', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        json: async () => ({ success: false, error: 'Demasiadas solicitudes de código.' })
      })
    );

    await expect(requestLoginCode('admin@tunegocio.com')).rejects.toThrow(
      'Demasiadas solicitudes de código.'
    );
  });
});
