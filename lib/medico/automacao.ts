import { randomUUID } from 'crypto';

import { getServerSupabase } from '@/lib/db/supabase';
import { limparBackupsExpirados, retomarReinicializacoesPendentes } from './dados';
import { hojeEmBrasilia } from '@/lib/vitrine/datas';
import { agoraFinanceiro } from './relogio-financeiro';

import { fluxosDaAutomacao, verificarFluxos } from './automacao-fluxos';
import { carregarEstado } from './service';
import { medicoEhPiloto, medicosPilotos } from './pilotos';
import type { AutomationActivity, AutomationOverview, AutomationState, EstadoMedico, Integracoes } from './types';
import { FLAGS_FINANCEIRAS, financeiraHabilitada } from './controles-financeiros';
import { verificadorFiscalConfigurado } from './validacao-fiscal';
import { controlesDoContadorConfigurados } from './nota-contador';

const INTERVALO_MS = 60 * 60 * 1000;

export function agendadorDaAutomacaoDisponivel(): boolean {
  return process.env.APP_ENV === 'production' && process.env.AREA_MEDICA_AUTOMACOES !== 'false';
}

const proximaRodada = (agora: Date) => new Date(agora.getTime() + INTERVALO_MS).toISOString();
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
  const [config, atividades, outbox, entradas] = await Promise.all([
    db.from('medico_automacao_config').select('estado, proxima_execucao_em, ultima_execucao_em, ultimo_resultado, ultimo_resumo, ultimo_erro, lock_expira_em').eq('user_id', userId).maybeSingle(),
    db.from('medico_automacao_atividades').select('id, execucao_id, automacao, descricao, resultado, status, created_at').eq('user_id', userId).order('created_at', { ascending: false }).limit(50),
    db.from('medico_outbox').select('id, acao, status, criado_em, enviado_em, modo_envio_nota, suspensa_em, retomada_em, demonstrativo_id, cirurgias_cobranca, rodada').eq('user_id', userId).order('criado_em', { ascending: false }).limit(400),
    db.from('medico_entradas').select('id, recebido_em, tratado_em, referencia_outbox, tipo:leitura->>tipo, duplicado:leitura->>duplicado, demonstrativo:leitura->>demonstrativo_aplicado, motivo:leitura->>motivo')
      .eq('user_id', userId).eq('canal', 'email').order('recebido_em', { ascending: false }).limit(20),
  ]);
  if (config.error) throw new Error(`[medico/automacao] leitura falhou: ${config.error.message}`);
  if (atividades.error) throw new Error(`[medico/automacao] histórico falhou: ${atividades.error.message}`);
  if (outbox.error) throw new Error(`[medico/automacao] fila de e-mails indisponível: ${outbox.error.code}`);
  const rotulos: Record<string, string> = {
    pendente: 'Aguardando envio ou nova tentativa.',
    processando: 'Envio reservado.',
    enviado: 'E-mail aceito pelo servidor SMTP.',
    falhou: 'Falha de envio. Confira a configuração.',
    revisao: 'Entrega incerta. Confira a caixa de saída antes de reenviar.',
    cancelado: 'Cancelado após pagamento ou contestação.',
  };
  const acoes: Record<string, string> = {
    pedido_nota: 'Solicitação de nota fiscal', envio_nota: 'Encaminhamento de nota',
    lembrete_contador: 'Lembrete ao contador', cobranca_pagamento: 'Cobrança de pagamento',
    cobranca_demonstrativo: 'Solicitação de demonstrativo', cobranca_divergencia: 'Pedido de esclarecimento',
  };
  const tipoDoEnvio = (item: NonNullable<typeof outbox.data>[number]) => {
    if (item.acao !== 'envio_nota') return item.acao;
    return item.modo_envio_nota === 'autorizado' ? 'envio_autorizado'
      : item.modo_envio_nota === 'independente' ? 'envio_nota' : 'envio_sem_evidencia';
  };
  const envios: AutomationActivity[] = (outbox.data ?? []).slice(0, 20).map((item) => ({
    id: item.id, execucao_id: '', automacao: 'E-mail', descricao: tipoDoEnvio(item) === 'envio_autorizado'
      ? 'Encaminhamento de nota conferida manualmente'
      : item.modo_envio_nota === 'manual_imediato' ? 'Envio manual de nota' : acoes[item.acao] ?? 'Envio',
    resultado: item.suspensa_em && !item.retomada_em && ['pendente', 'enviado'].includes(item.status)
      ? item.status === 'enviado' ? 'SMTP aceitou a cobrança das cirurgias elegíveis. Outros procedimentos aguardam conferência.'
        : 'Suspensa: demonstrativo relacionado em conferência.'
      : item.retomada_em && item.status === 'enviado' ? 'Retomada após a conferência. E-mail aceito pelo SMTP.' : rotulos[item.status] ?? '',
    status: item.status === 'enviado' ? 'sucesso' : 'atencao',
    created_at: item.enviado_em ?? item.criado_em,
  }));
  const verificacoes = ((atividades.data ?? []) as AutomationActivity[]).map((a) =>
    a.status === 'erro' ? { ...a, descricao: 'A verificação não terminou.', resultado: 'O sistema tentou de novo na rodada seguinte.' } : a,
  );
  const recebidas: AutomationActivity[] = (entradas.data ?? []).filter((item) => !!item.tipo || !!item.referencia_outbox).map((item) => ({
    id: item.id, execucao_id: '', automacao: 'Recebimento',
    descricao: item.duplicado === 'true' ? 'Demonstrativo duplicado'
      : item.demonstrativo ? 'Demonstrativo cadastrado'
        : item.motivo?.startsWith('Não foi possível recuperar ou processar') ? 'Falha no processamento do documento'
          : item.tipo === 'nota' ? (item.referencia_outbox ? 'Nota fiscal recebida do contador' : 'Nota recebida para conferência') : item.referencia_outbox ? 'Resposta recebida' : 'Documento recebido',
    resultado: item.duplicado === 'true' ? 'O demonstrativo já estava registrado.'
      : item.demonstrativo ? item.tratado_em ? 'Procedimentos conciliados.' : 'Procedimentos elegíveis conciliados. Há itens para conferir.'
        : item.tratado_em ? 'Processado.' : item.tipo === 'nota' && item.referencia_outbox ? 'Aguardando validação fiscal.' : 'Aguardando conferência.',
    status: item.tratado_em ? 'sucesso' : 'atencao',
    created_at: item.tratado_em ?? item.recebido_em,
  }));

  const fluxos = fluxosDaAutomacao({ ...estado, integracoes });
  const piloto = medicoEhPiloto(userId);
  const agendador_disponivel = piloto && agendadorDaAutomacaoDisponivel();
  const c = config.data;
  const executando = !!c?.lock_expira_em && new Date(c.lock_expira_em as string).getTime() > Date.now();
  let status: AutomationState;
  if (executando) status = 'executando';
  else if (c?.estado === 'pausada') status = 'pausada';
  else if (!agendadorDaAutomacaoDisponivel()) status = 'desativada_servidor';
  else if (!piloto) status = 'indisponivel_conta';
  else if (c?.estado === 'ativa' && c?.ultimo_resultado === 'erro') status = 'erro';
  else if (c?.estado === 'ativa') status = 'ativa';
  else if (!fluxos.some((f) => f.operacional)) status = 'incompleta';
  else status = 'inativa';

  const hospitais = estado.hospitais.filter((h) => !h.exemplo);
  const autorizados = hospitais.filter((h) => h.cobrar_auto && (h.email_cobrancas?.trim() || h.email_financeiro?.trim()));
  const autorizadosIds = new Set(autorizados.map((h) => h.id));
  const configuracoes = {
    pedido_nota: ['Solicitação de NF ao contador', !!estado.config.contador_email && hospitais.some((h) => h.pedido_nota_automatico)],
    lembrete_contador: ['Lembretes ao contador', !!estado.config.contador_email && hospitais.some((h) => h.lembrete_contador_auto)],
    envio_nota: ['Encaminhamento fiscal independente', verificadorFiscalConfigurado() && hospitais.some((h) => h.encaminhar_nota_auto)],
    envio_autorizado: ['Encaminhamento com autorização manual', true],
    cobranca_pagamento: ['Cobranças de pagamento', estado.demonstrativos.some((d) => autorizadosIds.has(d.hospital_id) && !!d.conferencia_hospitalar?.pagamento)],
    cobranca_demonstrativo: ['Solicitações de demonstrativo', autorizados.some((h) => (h.prazo_demonstrativo_fonte?.trim().length ?? 0) >= 3)],
    cobranca_divergencia: ['Questionamentos de divergência', estado.demonstrativos.some((d) => autorizadosIds.has(d.hospital_id) && !!d.conferencia_hospitalar?.divergencia)],
  } as const;
  const financeiro = (Object.keys(FLAGS_FINANCEIRAS) as (keyof typeof FLAGS_FINANCEIRAS)[]).map((id) => {
    const habilitada = financeiraHabilitada(id);
    const [nome, configurada] = configuracoes[id];
    const ultimo_envio = (outbox.data ?? []).filter((item) => item.status === 'enviado' && tipoDoEnvio(item) === id)
      .map((item) => item.enviado_em as string | null).filter((data): data is string => !!data).sort().at(-1) ?? null;
    const enviaAoContador = id === 'pedido_nota' || id === 'lembrete_contador';
    const temConfiguracao = configurada && !!integracoes.email_envio && !!integracoes.email_entrada
      && (!enviaAoContador || controlesDoContadorConfigurados());
    const agendaAtiva = agendador_disponivel && c?.estado === 'ativa';
    const situacao = !habilitada ? 'Desligada' : !temConfiguracao
      ? 'Falta configuração' : !agendador_disponivel || c?.estado !== 'ativa' ? 'Agendamento indisponível ou pausado'
        : ultimo_envio ? 'Envio registrado' : 'Pronta para processar';
    return { id, nome, habilitada, operacional: habilitada && temConfiguracao && agendaAtiva, situacao, ultimo_envio };
  });
  return {
    status,
    financeiro,
    eventos_financeiros: (outbox.data ?? []).map(({ demonstrativo_id, cirurgias_cobranca, acao, status, enviado_em, rodada, suspensa_em, retomada_em }) =>
      ({ demonstrativo_id, cirurgias_cobranca, acao, status, enviado_em, rodada, suspensa_em, retomada_em })),
    agendador_disponivel,
    proxima_execucao_em: agendador_disponivel ? (c?.proxima_execucao_em as string | null) ?? null : null,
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
    historico: [...verificacoes, ...envios, ...recebidas].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 50),
  };
}

export async function definirEstadoAutomacao(userId: string, acao: 'ativar' | 'pausar'): Promise<void> {
  const db = getServerSupabase();
  if (acao === 'pausar') {
    const { error } = await db.from('medico_automacao_config').upsert({ user_id: userId, estado: 'pausada', proxima_execucao_em: null, lock_token: null, lock_expira_em: null, updated_at: new Date().toISOString() });
    if (error) throw new Error(`[medico/automacao] pausa falhou: ${error.message}`);
    return;
  }
  if (!medicoEhPiloto(userId)) throw new Error('As verificações agendadas ainda não estão liberadas para esta conta.');
  if (!agendadorDaAutomacaoDisponivel()) throw new Error('O agendador do servidor não está disponível.');
  const { error } = await db.from('medico_automacao_config').upsert({ user_id: userId, estado: 'ativa', proxima_execucao_em: new Date().toISOString(), ultimo_erro: '', updated_at: new Date().toISOString() });
  if (error) throw new Error(`[medico/automacao] ativação falhou: ${error.message}`);
}

async function adquirirLease(userId: string, origem: 'manual' | 'agendada'): Promise<{ token: string; geracao: number } | null> {
  const token = randomUUID();
  const { data, error } = await getServerSupabase().rpc('reservar_automacao_medica', {
    p_user_id: userId, p_token: token, p_agendada: origem === 'agendada',
  });
  if (error) throw new Error(`[medico/automacao] reserva falhou: ${error.message}`);
  return data == null ? null : { token, geracao: Number(data) };
}

export async function executarAutomacao(userId: string, origem: 'manual' | 'agendada'): Promise<'executada' | 'ocupada'> {
  if (origem === 'agendada' && !medicoEhPiloto(userId)) return 'ocupada';
  const db = getServerSupabase();
  if (origem === 'manual') {
    const { error } = await db.from('medico_automacao_config').upsert({ user_id: userId, estado: 'inativa' },
      { onConflict: 'user_id', ignoreDuplicates: true });
    if (error) throw new Error('Não foi possível iniciar a verificação manual.');
  }
  const lease = await adquirirLease(userId, origem);
  if (!lease) return 'ocupada';
  const { token, geracao } = lease;
  const { data: execucao, error: erroExecucao } = await db.from('medico_automacao_execucoes').insert({ user_id: userId, origem, status: 'executando', geracao }).select('id').single();
  if (erroExecucao || !execucao) {
    await db.from('medico_automacao_config').update({ lock_token: null, lock_expira_em: null }).eq('user_id', userId).eq('lock_token', token);
    throw new Error(`[medico/automacao] registro falhou: ${erroExecucao?.message}`);
  }

  try {
    const { integracoesDe } = await import('./integracoes');
    const [base, integracoes] = await Promise.all([carregarEstado(userId), integracoesDe(userId)]);
    const atividades = verificarFluxos({ ...base, integracoes }, hojeEmBrasilia());
    if (origem === 'agendada' && financeiraHabilitada('pedido_nota')) {
      const { executarPedidosDeNota } = await import('./outbox');
      const enviados = await executarPedidosDeNota(userId, base);
      atividades.push({
        id: '', execucao_id: '', created_at: '',
        automacao: 'Solicitações de nota fiscal', descricao: 'Fila de faturamento verificada.',
        resultado: `${enviados} solicitação(ões) enviada(s).`, status: 'sucesso',
      });
    }
    if (origem === 'agendada' && (Object.keys(FLAGS_FINANCEIRAS) as (keyof typeof FLAGS_FINANCEIRAS)[]).some(financeiraHabilitada)) {
      const { executarFluxoEmail } = await import('./faturamento-automatico');
      const { encaminhadas, autorizadas, lembretes, cobrancas, demonstrativos, divergencias, revisoes } = await executarFluxoEmail(userId, base);
      atividades.push({
        id: '', execucao_id: '', created_at: '',
        automacao: 'Fluxo de e-mail', descricao: 'Faturamento e pendências verificados.',
        resultado: `SMTP aceitou ${encaminhadas} nota(s) com validação independente, ${autorizadas} com aprovação manual, ${lembretes} lembrete(s), ${cobrancas} cobrança(s) de pagamento, ${demonstrativos} solicitação(ões) de demonstrativo e ${divergencias} questionamento(s). ${revisoes} para revisão.`,
        status: revisoes ? 'atencao' : 'sucesso',
      });
    }
    const concluida = origem === 'agendada' ? await agoraFinanceiro() : new Date();
    const agora = concluida.toISOString();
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
      db.from('medico_automacao_config').update({ ultima_execucao_em: agora, proxima_execucao_em: proximaRodada(concluida), ultimo_resultado: 'sucesso', ultimo_resumo: resumo, ultimo_erro: '', lock_token: null, lock_expira_em: null, updated_at: agora }).eq('user_id', userId).eq('lock_token', token),
    ]);
    if (execucaoAtualizada.error || configAtualizada.error) throw new Error('Não foi possível finalizar o registro da execução.');
    return 'executada';
  } catch (erro) {
    const concluida = origem === 'agendada' ? await agoraFinanceiro().catch(() => null) : new Date();
    const agora = concluida?.toISOString() ?? 'now';
    const mensagem = erroSeguro(erro);
    await Promise.all([
      db.from('medico_automacao_atividades').insert({ execucao_id: execucao.id, user_id: userId, geracao, automacao: 'Verificação geral', descricao: 'A execução não foi concluída.', resultado: mensagem, status: 'erro', created_at: agora }),
      db.from('medico_automacao_execucoes').update({ status: 'erro', finalizada_em: agora, erro: mensagem }).eq('id', execucao.id).eq('user_id', userId),
      db.from('medico_automacao_config').update({
        ultima_execucao_em: agora, ...(concluida ? { proxima_execucao_em: proximaRodada(concluida), lock_token: null, lock_expira_em: null } : {}),
        ultimo_resultado: 'erro', ultimo_erro: mensagem, updated_at: agora,
      }).eq('user_id', userId).eq('lock_token', token),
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
  const pilotos = medicosPilotos();
  if (!pilotos.length) return { verificadas: 0, executadas: 0, falhas: 0 };
  const { processarDocumentosRecebidos } = await import('./processar-documentos');
  await processarDocumentosRecebidos().catch(() => console.error('[medico/documentos] falha ao consultar a fila'));
  const { data, error } = await getServerSupabase().from('medico_automacao_config').select('user_id').in('user_id', pilotos)
    .eq('estado', 'ativa').lte('proxima_execucao_em', 'now').limit(100);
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
