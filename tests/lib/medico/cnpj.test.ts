import { describe, expect, it } from 'vitest';
import { ConfigSchema, HospitalSchema } from '@/lib/medico/types';
import { formatarCnpj, isValidCnpj, normalizarCnpj } from '@/lib/validators/cnpj';
import {
  CNPJ_ALFANUMERICO_SINTETICO, CNPJ_ALFANUMERICO_SINTETICO_FORMATADO, CNPJ_INVALIDO_SINTETICO,
  CNPJ_NUMERICO_SINTETICO, CNPJ_NUMERICO_SINTETICO_FORMATADO,
} from '../../fixtures/medico/cnpj-sintetico';

const hospital = { nome: 'Hospital fictício' };

describe('CNPJ na Área Médica', () => {
  it.each([
    [CNPJ_NUMERICO_SINTETICO, CNPJ_NUMERICO_SINTETICO_FORMATADO],
    [CNPJ_ALFANUMERICO_SINTETICO, CNPJ_ALFANUMERICO_SINTETICO_FORMATADO],
  ])('aceita a base sintética %s com ou sem máscara', (canonico, formatado) => {
    expect(isValidCnpj(canonico)).toBe(true);
    expect(isValidCnpj(formatado.toLowerCase())).toBe(true);
    expect(formatarCnpj(canonico)).toBe(formatado);
    expect(normalizarCnpj(formatado)).toBe(canonico);
    expect(ConfigSchema.parse({ empresa_cnpj: canonico }).empresa_cnpj).toBe(formatado);
    expect(HospitalSchema.parse({ ...hospital, cnpj: formatado }).cnpj).toBe(canonico);
  });

  it.each([
    CNPJ_INVALIDO_SINTETICO, '11111111111111', '99123456000026', 'QATESTAB000085', 'QATESTAB0000AA',
    '99.123.456/0000--25', 'CNPJ 99.123.456/0000-25', '99.123.456/0000',
  ])('rejeita o CNPJ inválido %s para empresa e hospital', (cnpj) => {
    expect(isValidCnpj(cnpj)).toBe(false);
    expect(ConfigSchema.safeParse({ empresa_cnpj: cnpj }).success).toBe(false);
    expect(HospitalSchema.safeParse({ ...hospital, cnpj }).success).toBe(false);
  });

  it('permite deixar o CNPJ em branco no cadastro parcial', () => {
    expect(isValidCnpj('')).toBe(false);
    expect(ConfigSchema.parse({ empresa_cnpj: '  ' }).empresa_cnpj).toBe('');
    expect(ConfigSchema.partial().parse({})).not.toHaveProperty('empresa_cnpj');
    expect(HospitalSchema.parse({ ...hospital, cnpj: '' }).cnpj).toBe('');
  });
});
