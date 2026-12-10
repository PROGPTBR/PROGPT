import { hojeEmBrasilia } from '@/lib/vitrine/datas';
import { competenciaCanonica } from './competencia';
import { cirurgiaRealizada } from './agenda';
import { ficouDeFora, pagamentoIntegral } from './conciliacao';
import type { EstadoMedico } from './types';

export const SITUACOES_CONCILIACAO = [
  'Conciliado',
  'Aguardando demonstrativo',
  'Não localizado no demonstrativo',
  'Autorização parcial',
  'Divergência de valores',
  'Procedimento não cadastrado',
  'Necessita de conferência',
  'Pago',
] as const;
export type SituacaoConciliacao = (typeof SITUACOES_CONCILIACAO)[number];

export type LinhaConciliacao = {
  chave: string;
  cirurgia_id: string | null;
  demonstrativo_id: string | null;
  hospital_id: string;
  hospital: string;
  identificador: string;
  paciente: string;
  procedimento: string;
  data: string | null;
  competencia_cirurgia: string;
  competencia_demonstrativo: string;
  previsto: number | null;
  autorizado: number | null;
  diferenca: number | null;
  situacao: SituacaoConciliacao;
};

export function linhasDaConciliacao(estado: Pick<EstadoMedico, 'cirurgias' | 'demonstrativos' | 'hospitais'>, hoje = hojeEmBrasilia()): LinhaConciliacao[] {
  const linhas: LinhaConciliacao[] = estado.cirurgias.filter((c) => cirurgiaRealizada(c, hoje)).map((cirurgia) => {
    const demonstrativo = cirurgia.demonstrativo_id ? estado.demonstrativos.find((item) => item.id === cirurgia.demonstrativo_id) : null;
    const item = demonstrativo?.itens.find((linha) => linha.cirurgia_id === cirurgia.id) ?? null;
    const autorizado = item?.valor ?? null;
    let situacao: SituacaoConciliacao;
    if (demonstrativo && pagamentoIntegral(demonstrativo)) situacao = 'Pago';
    else if (demonstrativo && autorizado !== null) {
      if (cirurgia.valor !== null && autorizado < cirurgia.valor - 0.005) situacao = 'Autorização parcial';
      else if (cirurgia.valor !== null && Math.abs(autorizado - cirurgia.valor) > 0.005) situacao = 'Divergência de valores';
      else situacao = 'Conciliado';
    } else situacao = ficouDeFora(cirurgia, estado.demonstrativos) ? 'Não localizado no demonstrativo' : 'Aguardando demonstrativo';
    return {
      chave: `cirurgia:${cirurgia.id}`,
      cirurgia_id: cirurgia.id,
      demonstrativo_id: demonstrativo?.id ?? null,
      hospital_id: cirurgia.hospital_id,
      hospital: estado.hospitais.find((h) => h.id === cirurgia.hospital_id)?.nome ?? 'Hospital',
      identificador: cirurgia.registro,
      paciente: cirurgia.paciente,
      procedimento: cirurgia.procedimento,
      data: cirurgia.data,
      competencia_cirurgia: competenciaCanonica(cirurgia.competencia) ?? cirurgia.competencia ?? '',
      competencia_demonstrativo: competenciaCanonica(demonstrativo?.referencia) ?? demonstrativo?.referencia ?? '',
      previsto: cirurgia.valor,
      autorizado,
      diferenca: cirurgia.valor !== null && autorizado !== null ? Math.round((autorizado - cirurgia.valor) * 100) / 100 : null,
      situacao,
    };
  });
  for (const demonstrativo of estado.demonstrativos) {
    for (let indice = 0; indice < demonstrativo.itens.length; indice += 1) {
      const item = demonstrativo.itens[indice]!;
      if (item.cirurgia_id || (item.data && item.data > hoje)) continue;
      linhas.push({
        chave: `demonstrativo:${demonstrativo.id}:${indice}`,
        cirurgia_id: null,
        demonstrativo_id: demonstrativo.id,
        hospital_id: demonstrativo.hospital_id,
        hospital: estado.hospitais.find((h) => h.id === demonstrativo.hospital_id)?.nome ?? 'Hospital',
        identificador: item.registro ?? '',
        paciente: item.paciente,
        procedimento: item.procedimento,
        data: item.data,
        competencia_cirurgia: '',
        competencia_demonstrativo: competenciaCanonica(demonstrativo.referencia) ?? demonstrativo.referencia,
        previsto: null,
        autorizado: item.valor,
        diferenca: null,
        situacao: 'Procedimento não cadastrado',
      });
    }
  }
  return linhas.sort((a, b) => (b.data ?? '').localeCompare(a.data ?? '') || a.paciente.localeCompare(b.paciente));
}

export function indicadoresDaConciliacao(linhas: LinhaConciliacao[]) {
  const cirurgias = linhas.filter((linha) => !!linha.cirurgia_id);
  const previstoConhecido = cirurgias.every((linha) => linha.previsto !== null);
  const previsto = cirurgias.reduce((s, linha) => s + (linha.previsto ?? 0), 0);
  const autorizado = cirurgias.reduce((s, linha) => s + (linha.autorizado ?? 0), 0);
  return {
    realizadas: cirurgias.length,
    conciliadas: cirurgias.filter((linha) => ['Conciliado', 'Autorização parcial', 'Divergência de valores', 'Pago'].includes(linha.situacao)).length,
    aguardando: cirurgias.filter((linha) => linha.situacao === 'Aguardando demonstrativo').length,
    nao_localizadas: cirurgias.filter((linha) => linha.situacao === 'Não localizado no demonstrativo').length,
    divergencias: linhas.filter((linha) => ['Autorização parcial', 'Divergência de valores', 'Necessita de conferência'].includes(linha.situacao)).length,
    previsto,
    autorizado,
    nao_autorizado: Math.max(0, Math.round((previsto - autorizado) * 100) / 100),
    percentual: previstoConhecido && previsto > 0 ? Math.round((autorizado / previsto) * 10_000) / 100 : null,
    previstoConhecido,
  };
}
