import { randomUUID } from 'crypto';

import { getServerSupabase } from '@/lib/db/supabase';
import { limparBackupsExpirados, retomarReinicializacoesPendentes } from './dados';
import { hojeEmBrasilia } from '@/lib/vitrine/datas';

import { fluxosDaAutomacao, verificarFluxos } from './automacao-fluxos';
import { carregarEstado } from './service';
import type { AutomationActivity, AutomationOverview, AutomationState, EstadoMedico, Integracoes } from './types';

const INTERVALO_MS = 60 * 60 * 1000;
const LEASE_MS = 10 * 60 * 1000;

export function agendadorDaAutomacaoDisponivel(): boolean {
  return process.env.APP_ENV === 'production' && process.env.AREA_MEDICA_AUTOMACOES !== 'false';
}

const isoDepois = (ms: number) => new Date(Date.now() + ms).toISOString();
const erroSeguro = (erro: unknown) => {
  const texto = erro instanceof Error ? erro.message : 'Falha inesperada.';
  return texto.replace(/https?:\/\/\S+|bearer\s+\S+|token[=:]\s*\S+/gi, '[dado protegido]').slice(0, 300);
};

type EstadoBase = Omit<EstadoMedico, 'automacao'>;

/** O que o médico lê quando uma verificação falha. O texto técnico fica só no banco e no log. */
export const ERRO_PARA_O_MEDICO =
  'A última verificação não terminou. O sistema tenta de novo sozinho na próxima rodada, e os seus dados não foram alterados. Se continuar assim, fale com a 2B Supply.';

export async function obterAutomacao(userId: string, estado: EstadoBase, integracoes: Integracoes): Promise<AutomationOverview> {
  const db = getServerSupabase();
  const [config, atividades] = await Promise.all([
    db.from('medico_automacao_config').select('estado, proxima_execucao_em, ultima_execucao_em, ultimo_resultado, ultimo_resumo, ultimo_erro, lock_expira_em').eq('user_id', userId).maybeSingle(),
    db.from('medico_automacao_atividades').select('id, execucao_id, automacao, descricao, resultado, status, created_at').eq('user_id', userId).order('created_at', { ascending: false }).limit(50),
  ]);
  if (config.error) throw new Error(`[medico/automacao] leitura falhou: ${config.error.message}`);
  if (atividades.error) throw new Error(`[medico/automacao] histórico falhou: ${atividades.error.message}`);

  const fluxos = fluxosDaAutomacao({ ...estado, integracoes });
  const agendador_disponivel = agendadorDaAutomacaoDisponivel();
  const c = config.data;
  const executando = !!c?.lock_expira_em && new Date(c.lock_expira_em as string).getTime() > Date.now();
  let status: AutomationState;
  if (executando) status = 'executando';
  else if (c?.estado === 'pausada') status = 'pausada';
  else if (c?.estado === 'ativa' && !agendador_disponivel) status = 'erro';
  else if (c?.estado === 'ativa' && c?.ultimo_resultado === 'erro') status = 'erro';
  else if (c?.estado === 'ativa') status = 'ativa';
  else if (!fluxos.some((f) => f.operacional)) status = 'incompleta';
  else status = 'inativa';

  return {
    status,
    agendador_disponivel,
    proxima_execucao_em: (c?.proxima_execucao_em as string | null) ?? null,
    ultima_execucao_em: (c?.ultima_execucao_em as string | null) ?? null,
    ultimo_resultado: (c?.ultimo_resultado as 'sucesso' | 'erro' | null) ?? null,
    ultimo_resumo: typeof c?.ultimo_resumo === 'object' && c.ultimo_resumo ? (c.ultimo_resumo as Record<string, number>) : {},
    ultimo_erro:
      status === 'erro' && !agendador_disponivel
        ? 'As verificações automáticas estão desligadas no servidor. A 2B Supply já foi avisada; enquanto isso, tudo continua funcionando quando você abre o app.'
        : c?.ultimo_erro
          ? ERRO_PARA_O_MEDICO
          : '',
    fluxos,
    // Linha de erro do histórico também não mostra o texto técnico.
    historico: ((atividades.data ?? []) as AutomationActivity[]).map((a) => (a.status === 'erro' ? { ...a, descricao: 'A verificação não terminou.', resultado: 'O sistema tentou de novo na rodada seguinte.' } : a)),
  };
}

export async function definirEstadoAutomacao(userId: string, acao: 'ativar' | 'pausar'): Promise<void> {
  const db = getServerSupabase();
  if (acao === 'pausar') {
    const { error } = await db.from('medico_automacao_config').upsert({ user_id: userId, estado: 'pausada', proxima_execucao_em: null, lock_token: null, lock_expira_em: null, updated_at: new Date().toISOString() });
    if (error) throw new Error(`[medico/automacao] pausa falhou: ${error.message}`);
    return;
  }
  if (!agendadorDaAutomacaoDisponivel()) throw new Error('O agendador do servidor não está disponível.');
  const { error } = await db.from('medico_automacao_config').upsert({ user_id: userId, estado: 'ativa', proxima_execucao_em: new Date().toISOString(), ultimo_erro: '', updated_at: new Date().toISOString() });
  if (error) throw new Error(`[medico/automacao] ativação falhou: ${error.message}`);
}

async function adquirirLease(userId: string): Promise<{ token: string; geracao: number } | null> {
  const token = randomUUID();
  const agora = new Date().toISOString();
  const { data, error } = await getServerSupabase()
    .from('medico_automacao_config')
    .update({ lock_token: token, lock_expira_em: isoDepois(LEASE_MS), updated_at: agora })
    .eq('user_id', userId)
    .eq('estado', 'ativa')
    .or(`lock_expira_em.is.null,lock_expira_em.lt.${agora}`)
    .select('user_id, geracao');
  if (error) throw new Error(`[medico/automacao] reserva falhou: ${error.message}`);
  return data?.length ? { token, geracao: Number(data[0]?.geracao ?? 0) } : null;
}

export async function executarAutomacao(userId: string, origem: 'manual' | 'agendada'): Promise<'executada' | 'ocupada'> {
  const lease = await adquirirLease(userId);
  if (!lease) return 'ocupada';
  const { token, geracao } = lease;
  const db = getServerSupabase();
  const { data: execucao, error: erroExecucao } = await db.from('medico_automacao_execucoes').insert({ user_id: userId, origem, status: 'executando', geracao }).select('id').single();
  if (erroExecucao || !execucao) {
    await db.from('medico_automacao_config').update({ lock_token: null, lock_expira_em: null }).eq('user_id', userId).eq('lock_token', token);
    throw new Error(`[medico/automacao] registro falhou: ${erroExecucao?.message}`);
  }

  try {
    const { integracoesDe } = await import('./integracoes');
    const [base, integracoes] = await Promise.all([carregarEstado(userId), integracoesDe(userId)]);
    const atividades = verificarFluxos({ ...base, integracoes }, hojeEmBrasilia());
    const agora = new Date().toISOString();
    // O id é gerado pelo banco. Mandar a chave "id" vazia (mesmo undefined) faz o
    // PostgREST inserir null e o banco recusar a linha: era o erro que aparecia na tela.
    const linhas = atividades.map(({ automacao, descricao, resultado, status }) => ({ automacao, descricao, resultado, status, execucao_id: execucao.id, user_id: userId, geracao, created_at: agora }));
    if (linhas.length > 0) {
      const { error: erroAtividades } = await db.from('medico_automacao_atividades').insert(linhas, { defaultToNull: false });
      if (erroAtividades) throw new Error(`[medico/automacao] atividades falharam: ${erroAtividades.message}`);
    }
    const atencoes = atividades.filter((a) => a.status === 'atencao').length;
    const resumo = { verificacoes: atividades.length, atencoes };
    const texto = atividades.length === 0 ? 'Nada para verificar ainda: conclua o passo a passo.' : atencoes ? `${atencoes} item(ns) precisam de atenção.` : 'Nenhuma pendência nova encontrada.';
    const [execucaoAtualizada, configAtualizada] = await Promise.all([
      db.from('medico_automacao_execucoes').update({ status: 'sucesso', finalizada_em: agora, resumo: texto }).eq('id', execucao.id).eq('user_id', userId),
      db.from('medico_automacao_config').update({ ultima_execucao_em: agora, proxima_execucao_em: isoDepois(INTERVALO_MS), ultimo_resultado: 'sucesso', ultimo_resumo: resumo, ultimo_erro: '', lock_token: null, lock_expira_em: null, updated_at: agora }).eq('user_id', userId).eq('lock_token', token),
    ]);
    if (execucaoAtualizada.error || configAtualizada.error) throw new Error('Não foi possível finalizar o registro da execução.');
    return 'executada';
  } catch (erro) {
    const agora = new Date().toISOString();
    const mensagem = erroSeguro(erro);
    await Promise.all([
      db.from('medico_automacao_atividades').insert({ execucao_id: execucao.id, user_id: userId, geracao, automacao: 'Verificação geral', descricao: 'A execução não foi concluída.', resultado: mensagem, status: 'erro', created_at: agora }),
      db.from('medico_automacao_execucoes').update({ status: 'erro', finalizada_em: agora, erro: mensagem }).eq('id', execucao.id).eq('user_id', userId),
      db.from('medico_automacao_config').update({ ultima_execucao_em: agora, proxima_execucao_em: isoDepois(INTERVALO_MS), ultimo_resultado: 'erro', ultimo_erro: mensagem, lock_token: null, lock_expira_em: null, updated_at: agora }).eq('user_id', userId).eq('lock_token', token),
    ]);
    throw erro;
  }
}

export async function executarAutomacoesAgendadas(): Promise<{ verificadas: number; executadas: number; falhas: number }> {
  // O mesmo cron já usado pela Área Médica aplica a retenção de 30 dias dos
  // backups privados, sem criar uma segunda dependência de infraestrutura.
  await limparBackupsExpirados().catch((error) => console.error('[medico/backup-retention]', error instanceof Error ? error.message : error));
  await retomarReinicializacoesPendentes().catch((error) => console.error('[medico/reset-recovery]', error instanceof Error ? error.message : error));
  const { limparOriginaisInterrompidos } = await import('./documentos');
  await limparOriginaisInterrompidos().catch(() => console.error('[medico/documentos] falha ao limpar uploads interrompidos'));
  if (!agendadorDaAutomacaoDisponivel()) return { verificadas: 0, executadas: 0, falhas: 0 };
  const { processarDocumentosRecebidos } = await import('./processar-documentos');
  await processarDocumentosRecebidos().catch(() => console.error('[medico/documentos] falha ao consultar a fila'));
  const agora = new Date().toISOString();
  const { data, error } = await getServerSupabase().from('medico_automacao_config').select('user_id').eq('estado', 'ativa').lte('proxima_execucao_em', agora).limit(100);
  if (error) throw new Error(`[medico/automacao] fila falhou: ${error.message}`);
  let executadas = 0;
  let falhas = 0;
  for (const item of data ?? []) {
    try {
      if ((await executarAutomacao(item.user_id as string, 'agendada')) === 'executada') executadas += 1;
    } catch (erro) {
      falhas += 1;
      console.error('[medico/automacao] execução agendada falhou:', erroSeguro(erro));
    }
  }
  return { verificadas: data?.length ?? 0, executadas, falhas };
}
