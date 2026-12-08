import { isValidCnpj } from '@/lib/validators/cnpj';
import type { Hospital, MedicoConfig } from './types';

export const AVISO_CNPJ_INVALIDO = 'CNPJ inválido. Confira os 14 caracteres e os dois dígitos verificadores.';

export function cnpjPreenchidoInvalido(cnpj: string) {
  return cnpj.trim() !== '' && !isValidCnpj(cnpj);
}

export function empresaMedicaCompleta(config: Pick<MedicoConfig, 'empresa_nome' | 'empresa_cnpj'>) {
  return !!config.empresa_nome.trim() && isValidCnpj(config.empresa_cnpj);
}

export function hospitalFiscalmenteCompleto(hospital: Pick<Hospital, 'razao_social' | 'cnpj'>) {
  return !!hospital.razao_social?.trim() && isValidCnpj(hospital.cnpj ?? '');
}
