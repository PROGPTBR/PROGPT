import type { Entrada, Hospital } from './types';

export const REMETENTE_SEM_AUTORIZACAO = 'O remetente autenticado não está autorizado para este hospital ou médico.';
export const REMETENTE_SEM_AUTENTICACAO = 'A origem do e-mail não pôde ser autenticada. Confira o original.';

const nomeComparavel = (nome: string) => nome.trim().replace(/\s+/g, ' ').toLowerCase();

export function hospitalDaRevisaoDeRemetente(entrada: Entrada, hospitais: Hospital[]): Hospital | undefined {
  const linhas = entrada.leitura?.linhas;
  const nome = nomeComparavel(linhas?.[0]?.hospital ?? '');
  if (!nome || !linhas?.length) return;
  const candidatos = hospitais.filter((h) => !h.exemplo && nomeComparavel(h.nome) === nome);
  if (candidatos.length !== 1) return;
  const hospital = candidatos[0]!;
  if (linhas.every((linha) => nomeComparavel(linha.hospital ?? '') === nome && (!linha.hospital_id || linha.hospital_id === hospital.id))) {
    return hospital;
  }
}
