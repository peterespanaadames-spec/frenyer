import { describe, expect, it } from 'vitest';
import {
  caracasDateKey,
  computeBankAmountForCurrency,
  computeBankTransferTargetAmount,
  computePaymentAmounts,
  isManualRateActiveToday,
  isUsableRate,
  roundMoney,
  roundRate,
  selectOrgAppliedRate
} from '../../api/rates';

describe('tasas de cambio y redondeo', () => {
  it('redondea tasas a 4 decimales e importes a 2 decimales', () => {
    expect(roundRate(950.64694)).toBe(950.6469);
    expect(roundRate('950.64695')).toBe(950.647);
    expect(roundRate('abc')).toBe(0);
    expect(roundMoney(9506.469)).toBe(9506.47);
    expect(roundMoney('10.005')).toBe(10.01);
    expect(roundMoney(undefined)).toBe(0);
  });

  it('rechaza tasas nulas, no numéricas o menores o iguales a 1', () => {
    expect(isUsableRate(950.64)).toBe(true);
    expect(isUsableRate(1)).toBe(false);
    expect(isUsableRate(0)).toBe(false);
    expect(isUsableRate(-5)).toBe(false);
    expect(isUsableRate('abc')).toBe(false);
    expect(isUsableRate(null)).toBe(false);
  });

  it('calcula el día calendario de Caracas (UTC-4) en el cambio de medianoche', () => {
    // 2026-12-29 03:30 UTC = 2026-12-28 23:30 en Caracas
    expect(caracasDateKey('2026-12-29T03:30:00.000Z')).toBe('2026-12-28');
    // 2026-12-29 04:30 UTC = 2026-12-29 00:30 en Caracas
    expect(caracasDateKey('2026-12-29T04:30:00.000Z')).toBe('2026-12-29');
    expect(caracasDateKey('fecha-invalida')).toBe('');
  });

  it('la tasa manual solo rige el mismo día de Caracas', () => {
    const manual = { rate: 955.5, dayKey: '2026-12-29' };
    expect(isManualRateActiveToday(manual, '2026-12-29')).toBe(true);
    expect(isManualRateActiveToday(manual, '2026-12-30')).toBe(false);
    expect(isManualRateActiveToday({ rate: 0, dayKey: '2026-12-29' }, '2026-12-29')).toBe(false);
    expect(isManualRateActiveToday(null, '2026-12-29')).toBe(false);
  });

  it('prioriza la tasa manual activa; si expiró o falta, usa la BCV', () => {
    const todayKey = '2026-12-29';
    expect(
      selectOrgAppliedRate({ manual: { rate: 955.5, dayKey: todayKey }, bcvRate: 950.6469, todayKey })
    ).toEqual({ rate: 955.5, source: 'MANUAL' });

    expect(
      selectOrgAppliedRate({ manual: { rate: 955.5, dayKey: '2026-12-28' }, bcvRate: 950.6469, todayKey })
    ).toEqual({ rate: 950.6469, source: 'BCV' });

    expect(selectOrgAppliedRate({ bcvRate: 950.6469, todayKey })).toEqual({
      rate: 950.6469,
      source: 'BCV'
    });

    expect(selectOrgAppliedRate({ bcvRate: 0, todayKey })).toEqual({ rate: null, source: null });
  });

  it('calcula pagos canónicos en VES a la tasa resuelta y redondea a 2 decimales', () => {
    expect(computePaymentAmounts(10, 950.6469)).toEqual({
      amountUsd: 10,
      amountVes: 9506.47,
      rate: 950.6469
    });
    expect(computePaymentAmounts('7.25', '950.0484')).toEqual({
      amountUsd: 7.25,
      amountVes: 6887.85,
      rate: 950.0484
    });
  });

  it('mueve cuentas VES en bolívares y cuentas USD en dólares', () => {
    expect(computeBankAmountForCurrency(25, 950.6469, 'VES')).toEqual({
      currency: 'VES',
      amount: 23766.17,
      rate: 950.6469
    });
    expect(computeBankAmountForCurrency(25, 950.6469, 'USD')).toEqual({
      currency: 'USD',
      amount: 25,
      rate: 950.6469
    });
  });

  it('convierte el monto destino de transferencias igual que la RPC bancaria', () => {
    expect(
      computeBankTransferTargetAmount({
        sourceAmount: 100,
        rate: 950.6469,
        sourceCurrency: 'USD',
        targetCurrency: 'VES'
      })
    ).toBe(95064.69);
    expect(
      computeBankTransferTargetAmount({
        sourceAmount: 95064.69,
        rate: 950.6469,
        sourceCurrency: 'VES',
        targetCurrency: 'USD'
      })
    ).toBe(100);
    expect(
      computeBankTransferTargetAmount({
        sourceAmount: 40,
        rate: 950.6469,
        sourceCurrency: 'USD',
        targetCurrency: 'USD'
      })
    ).toBe(40);
    // Entre la misma moneda no se requiere tasa.
    expect(
      computeBankTransferTargetAmount({
        sourceAmount: 40,
        rate: 0,
        sourceCurrency: 'VES',
        targetCurrency: 'VES'
      })
    ).toBe(40);
    // Entre monedas distintas sin tasa válida no se inventa un monto.
    expect(
      computeBankTransferTargetAmount({
        sourceAmount: 40,
        rate: 1,
        sourceCurrency: 'USD',
        targetCurrency: 'VES'
      })
    ).toBe(0);
  });

  it('una tasa manual con fecha de otro día no se aplica como vigente', () => {
    expect(
      selectOrgAppliedRate({
        manual: { rate: 955.5, dayKey: '2026-12-30' },
        bcvRate: 950.6469,
        todayKey: '2026-12-29'
      })
    ).toEqual({ rate: 950.6469, source: 'BCV' });
  });

  it('normaliza la moneda de la cuenta bancaria al mover importes', () => {
    expect(computeBankAmountForCurrency('12.345', 950.6469, 'ves')).toEqual({
      currency: 'VES',
      amount: 11740.49,
      rate: 950.6469
    });
    expect(computeBankAmountForCurrency(12.345, 950.6469)).toEqual({
      currency: 'USD',
      amount: 12.35,
      rate: 950.6469
    });
  });
});
