import { describe, expect, it } from 'vitest';
import {
  buildPaymentReminderMessage,
  buildPaymentReminderUrl,
  formatWhatsAppPhone,
  greetingForHour
} from './paymentReminder';

describe('formatWhatsAppPhone', () => {
  it('limpia espacios, guiones y paréntesis', () => {
    expect(formatWhatsAppPhone('(+58) 412-123-45-67')).toBe('584121234567');
    expect(formatWhatsAppPhone('0412 123 4567')).toBe('584121234567');
  });

  it('cambia el 0 inicial por 58 en los prefijos móviles venezolanos', () => {
    expect(formatWhatsAppPhone('0412-1234567')).toBe('584121234567');
    expect(formatWhatsAppPhone('0414-1234567')).toBe('584141234567');
    expect(formatWhatsAppPhone('0424-1234567')).toBe('584241234567');
    expect(formatWhatsAppPhone('0416-1234567')).toBe('584161234567');
    expect(formatWhatsAppPhone('0426-1234567')).toBe('584261234567');
  });

  it('mantiene números que ya traen 58 y prefija los de 10 dígitos', () => {
    expect(formatWhatsAppPhone('584121234567')).toBe('584121234567');
    expect(formatWhatsAppPhone('00584121234567')).toBe('584121234567');
    expect(formatWhatsAppPhone('4121234567')).toBe('584121234567');
  });

  it('devuelve vacío si no hay teléfono', () => {
    expect(formatWhatsAppPhone('')).toBe('');
    expect(formatWhatsAppPhone('   ')).toBe('');
    expect(formatWhatsAppPhone('---')).toBe('');
  });
});

describe('greetingForHour', () => {
  it('usa buenos días antes del mediodía', () => {
    expect(greetingForHour(new Date(2026, 11, 15, 0, 0))).toBe('buenos días');
    expect(greetingForHour(new Date(2026, 11, 15, 11, 59))).toBe('buenos días');
  });

  it('usa buenas tardes de 12:00 m. a 6:59 p. m.', () => {
    expect(greetingForHour(new Date(2026, 11, 15, 12, 0))).toBe('buenas tardes');
    expect(greetingForHour(new Date(2026, 11, 15, 18, 59))).toBe('buenas tardes');
  });

  it('usa buenas noches desde las 7:00 p. m.', () => {
    expect(greetingForHour(new Date(2026, 11, 15, 19, 0))).toBe('buenas noches');
    expect(greetingForHour(new Date(2026, 11, 15, 23, 59))).toBe('buenas noches');
  });
});

describe('buildPaymentReminderMessage', () => {
  it('arma el mensaje con saludo, empresa, nota y monto USD / Bs', () => {
    const message = buildPaymentReminderMessage({
      customerName: 'María Pérez',
      businessName: 'Bodega La Esquina',
      docNumber: '00000042',
      amountUsd: 12.5,
      rate: 40,
      now: new Date(2026, 11, 15, 9, 0)
    });

    expect(message).toBe(
      [
        'Hola, buenos días, María Pérez. 👋',
        'Le saludamos cordialmente desde Bodega La Esquina. Le escribimos para recordarle de manera amable que tiene un saldo pendiente registrado en nuestro sistema correspondiente a la Nota/Factura N.° 00000042, por un monto de $ 12.50 / Bs. 500,00.',
        'Agradecemos mucho si puede comunicarse con nosotros o pasar por el local a la brevedad posible para coordinar su pago. ¡Quedamos a su orden y muchas gracias por su preferencia! 🤝'
      ].join('\n')
    );
  });

  it('redondea el monto a dos decimales', () => {
    const message = buildPaymentReminderMessage({
      customerName: 'Pedro Ruiz',
      businessName: 'Frenyer',
      docNumber: 'FAC-1',
      amountUsd: 10.006,
      rate: 40,
      now: new Date(2026, 11, 15, 20, 0)
    });
    expect(message).toContain('Hola, buenas noches, Pedro Ruiz. 👋');
    expect(message).toContain('$ 10.01 / Bs. 400,40');
  });
});

describe('buildPaymentReminderUrl', () => {
  it('abre wa.me con teléfono internacional y mensaje codificado', () => {
    const url = buildPaymentReminderUrl({
      phone: '0412 123-4567',
      customerName: 'María Pérez',
      businessName: 'Bodega La Esquina',
      docNumber: '00000042',
      amountUsd: 12.5,
      rate: 40,
      now: new Date(2026, 11, 15, 13, 0)
    });

    expect(url.startsWith('https://wa.me/584121234567?text=')).toBe(true);
    const encoded = url.split('?text=')[1];
    expect(encoded).not.toContain(' ');
    expect(decodeURIComponent(encoded)).toContain('Hola, buenas tardes, María Pérez. 👋');
    expect(decodeURIComponent(encoded)).toContain('Nota/Factura N.° 00000042');
  });

  it('devuelve vacío cuando no hay teléfono y no codifica el mensaje', () => {
    const url = buildPaymentReminderUrl({
      phone: '',
      customerName: 'María Pérez',
      businessName: 'Bodega La Esquina',
      docNumber: '00000042',
      amountUsd: 12.5,
      rate: 40,
      now: new Date(2026, 11, 15, 13, 0)
    });

    expect(url).toBe('');
    const phoneOnly = buildPaymentReminderUrl({
      phone: '0414-5556677',
      customerName: 'Ana',
      businessName: 'Frenyer',
      docNumber: 'N-1',
      amountUsd: 5,
      rate: 40,
      now: new Date(2026, 11, 15, 13, 0)
    });
    expect(phoneOnly.startsWith('https://wa.me/584145556677?text=')).toBe(true);
  });
});
