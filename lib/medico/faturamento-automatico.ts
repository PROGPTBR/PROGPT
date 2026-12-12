import { getServerSupabase } from '@/lib/db/supabase';
import { hojeEmBrasilia } from '@/lib/vitrine/datas';
import { areaMedicaLiberada } from './acesso';
import { demonstrativoTemCirurgiaPendente } from './agenda';
import { diasEntre, ficouDeFora, limiteDoDemonstrativo, pagamentoIntegral, paraCobrar, pendencias } from './conciliacao';
import { getEmailConfigStatus } from '@/lib/email/client';
import { cobranca, envioDaNota } from './mensagens';
import { nomeDoArquivo, planilhaDePendencias } from './planilha-pendencias';
import { notaGuardada } from './documentos';
import { aliasDoMedico } from './integracoes';
import { enviarPelaFila, revisarEnviosInterrompidos, type AcaoOutbox, type MensagemOutbox } from './outbox';
import { carregarEstado, demonstrativoDoUsuario, RegraMedica } from './service';
import { medicoEhPiloto } from './pilotos';
import { financeiraHabilitada } from './controles-financeiros';
import { evidenciasDeNotas, prepararEncaminhamentoComEvidencia } from './despacho-nota';
import { verificadorFiscalConfigurado } from './validacao-fiscal';
import { diaFinanceiro } from './relogio-financeiro';
import { lembreteDoContadorPermitido } from './nota-contador';
import { competenciaCanonica } from './competencia';

type Estado = Awaited<ReturnType<typeof carregarEstado>>;
type Acao = Exclude<AcaoOutbox, 'pedido_nota'>;
type Historico = { id: string; acao: Acao; rodada: number; status: string; enviado_em: string | null };
type Hosp = Estado['hospitais'][number];
export const emailCobrancaAutomatica = (h: Hosp) => h.email_cobrancas?.trim() || h.email_financeiro?.trim() || '';

export function rodadaDeEnvio(historico: Historico[], dias: number, limite: number, hoje: string): number | null {
  const ultima = [...historico].sort((a, b) => b.rodada - a.rodada)[0];
  if (!ultima) return limite > 0 ? 1 : null;
  if (ultima.status === 'pendente') return ultima.rodada <= limite ? ultima.rodada : null;
  if (ultima.status !== 'enviado' || !ultima.enviado_em || ultima.rodada >= limite) return null;
  const ultimoDia = hojeEmBrasilia(new Date(ultima.enviado_em));
  return diasEntre(ultimoDia, hoje) >= dias ? ultima.rodada + 1 : null;
}

function pendenciasDoHospital(estado: Estado, hoje: string) {
  const grupos = new Map<string, { hospital_id: string; referencia: string; cirurgias: string[]; ausenciasConfirmadas: number; parcial: boolean }>();
  for (const p of pendencias(estado.cirurgias, estado.hospitais, hoje, estado.demonstrativos)) {
    const c = p.cirurgia;
    const h = estado.hospitais.find((hospital) => hospital.id === c.hospital_id && !hospital.exemplo && hospital.cobrar_auto);
    if (!h || c.exemplo || !emailCobrancaAutomatica(h) || (h.prazo_demonstrativo_fonte?.trim().length ?? 0) < 3) continue;
    const mes = c.data.slice(0, 7);
    if (c.competencia?.trim() && competenciaCanonica(c.competencia) !== mes) continue;
    if (diasEntre(limiteDoDemonstrativo(c.data, h), hoje) < (h.cobrar_tolerancia ?? 1)) continue;
    if (p.diasSemResposta !== null && p.diasSemResposta < (h.cobrar_intervalo ?? 7)) continue;
    const referencia = c.data.slice(0, 7);
    const chave = `${h.id}:${referencia}`;
    const grupo = grupos.get(chave) ?? { hospital_id: h.id, referencia, cirurgias: [], ausenciasConfirmadas: 0, parcial: false };
    if (ficouDeFora(c, estado.demonstrativos)) grupo.ausenciasConfirmadas++;
    grupo.parcial ||= estado.demonstrativos.some((d) => d.hospital_id === h.id && d.tipo === 'hospital' && !d.exemplo &&
      competenciaCanonica(d.referencia) === referencia && !d.cobertura_integral);
    grupo.cirurgias.push(c.id);
    grupos.set(chave, grupo);
  }
  return grupos;
}

async function respostaEmRevisao(userId: string, historico: Historico[], permitirProcessamentoParcial = false): Promise<boolean> {
  if (!historico.length) return false;
  const resposta = await getServerSupabase().from('medico_entradas').select('id, leitura')
    .eq('user_id', userId).is('tratado_em', null).in('referencia_outbox', historico.map((item) => item.id));
  return !!resposta.error || !!resposta.data?.some((entrada) => {
    if (!permitirProcessamentoParcial) return true;
    const leitura = entrada.leitura as { tipo?: string; linhas?: { data?: string; paciente?: string; procedimento?: string }[] } | null;
    return !leitura || !['autorizacao', 'complementar'].includes(leitura.tipo ?? '')
      || !leitura.linhas?.some((linha) => linha.data && linha.paciente && linha.procedimento);
  });
}

async function cobrarDemonstrativos(userId: string, estado: Estado, hoje: string, replyTo: string) {
  const db = getServerSupabase();
  let enviados = 0;
  let revisoes = 0;
  for (const grupo of [...pendenciasDoHospital(estado, hoje).values()].slice(0, 10)) {
    const h = estado.hospitais.find((item) => item.id === grupo.hospital_id)!;
    const historico = await db.from('medico_outbox').select('id,acao,rodada,status,enviado_em')
      .eq('user_id', userId).eq('acao', 'cobranca_demonstrativo').eq('hospital_id', h.id).eq('referencia', grupo.referencia);
    if (historico.error) throw new Error('[medico/outbox] histórico de demonstrativos indisponível');
    const anteriores = (historico.data ?? []) as Historico[];
    const rodada = rodadaDeEnvio(anteriores, h.cobrar_intervalo ?? 7, h.cobrar_limite ?? 3, hoje);
    if (!rodada || await respostaEmRevisao(userId, anteriores)) { revisoes++; continue; }
    const result = await enviarPelaFila(userId, { hospital_id: grupo.hospital_id, referencia: grupo.referencia },
      'cobranca_demonstrativo', rodada, replyTo, async () => {
        const atual = await carregarEstado(userId);
        const h = atual.hospitais.find((h) => h.id === grupo.hospital_id);
        const pendencia = pendenciasDoHospital(atual, hoje).get(`${grupo.hospital_id}:${grupo.referencia}`);
        if (!h || !pendencia || rodada > (h.cobrar_limite ?? 3) || await respostaEmRevisao(userId, anteriores)) return null;
        const cirurgias = await separarCirurgiasEmConferencia(userId, pendencia.cirurgias);
        return {
          para: emailCobrancaAutomatica(h),
          assunto: `Demonstrativo de honorários (${grupo.referencia})`,
          corpo: `Olá. Temos ${cirurgias.length} procedimento(s) sem demonstrativo correspondente na competência ${grupo.referencia}. ` +
            (pendencia.ausenciasConfirmadas && cirurgias.length === pendencia.cirurgias.length
              ? 'O demonstrativo foi confirmado como integral. Poderiam conferir os procedimentos que ficaram de fora?'
              : pendencia.parcial ? 'Recebemos parte da documentação. Poderiam informar se haverá um demonstrativo complementar?'
                : 'Poderiam encaminhar o demonstrativo ou informar a situação pelo canal habitual?') +
            '\n\nObrigado.',
          cirurgiasSemDemonstrativo: cirurgias,
        };
      });
    if (result === 'enviado') enviados++;
  }
  return { enviados, revisoes };
}

async function separarCirurgiasEmConferencia(userId: string, ids: string[]) {
  const { data, error } = await getServerSupabase().rpc('cirurgias_com_demonstrativo_em_conferencia', {
    p_user_id: userId, p_cirurgias: ids,
  });
  if (error) throw new RegraMedica('Não foi possível conferir os demonstrativos recebidos antes do envio.');
  const suspensas = new Set((data ?? []).map((item: { cirurgia_id: string }) => item.cirurgia_id));
  const livres = ids.filter((id) => !suspensas.has(id));
  // Com todas suspensas, a validação final registra a suspensão na fila.
  return livres.length ? livres : ids;
}

export async function enviarCobrancaHospitalManual(userId: string, hospitalId: string, corpo: string | undefined) {
  const hoje = await diaFinanceiro();
  const estado = await carregarEstado(userId);
  const hospital = estado.hospitais.find((h) => h.id === hospitalId && !h.exemplo);
  const abertas = hospital ? paraCobrar(estado.cirurgias, estado.demonstrativos, hospitalId, hoje, estado.hospitais) : [];
  if (!hospital || !abertas.length) throw new RegraMedica('Não há cirurgias pendentes nesse hospital.');
  const replyTo = aliasDoMedico(userId) || estado.config.medico_email.trim() || getEmailConfigStatus().from;
  let enviados = 0;
  for (const referencia of new Set(abertas.map((c) => c.data.slice(0, 7)))) {
    const { data, error } = await getServerSupabase().from('medico_outbox').select('id,acao,rodada,status,enviado_em')
      .eq('user_id', userId).eq('acao', 'cobranca_demonstrativo').eq('hospital_id', hospitalId).eq('referencia', referencia);
    if (error) throw new RegraMedica('Não foi possível conferir o histórico de cobranças.');
    const historico = (data ?? []) as Historico[];
    const rodada = rodadaDeEnvio(historico, 1, Number.MAX_SAFE_INTEGER, hoje);
    if (!rodada || await respostaEmRevisao(userId, historico, true)) continue;
    const envio = await enviarPelaFila(userId, { hospital_id: hospitalId, referencia }, 'cobranca_demonstrativo', rodada, replyTo, async () => {
      const atual = await carregarEstado(userId);
      const h = atual.hospitais.find((item) => item.id === hospitalId && !item.exemplo);
      const candidatas = paraCobrar(atual.cirurgias, atual.demonstrativos, hospitalId, hoje, atual.hospitais)
        .filter((c) => c.data.slice(0, 7) === referencia);
      if (!h || !candidatas.length || await respostaEmRevisao(userId, historico, true)) return null;
      const ids = new Set(await separarCirurgiasEmConferencia(userId, candidatas.map((c) => c.id)));
      const cirurgias = candidatas.filter((c) => ids.has(c.id));
      const mensagem = cobranca(cirurgias, h, atual.config);
      return {
        ...mensagem,
        corpo: corpo?.trim().slice(0, 20_000) || mensagem.corpo,
        cc: atual.config.medico_email.trim() || undefined,
        cirurgiasSemDemonstrativo: [...ids],
        anexo: {
          nome: nomeDoArquivo(h, atual.config, hoje),
          buf: await planilhaDePendencias(cirurgias, atual.config),
          mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        },
      };
    }, { manual: true });
    if (envio === 'enviado') enviados++;
  }
  if (!enviados) throw new RegraMedica('Nenhuma cobrança foi enviada. Confira o histórico e os demonstrativos em conferência.');
}

const motivosDivergencia = {
  valor: 'diferença entre os valores registrados e os valores autorizados',
  glosa: 'glosa registrada',
  parcial: 'autorização parcial registrada',
  procedimento: 'procedimento ainda não reconhecido',
} as const;

async function pedirEsclarecimento(userId: string, estado: Estado, hoje: string, replyTo: string) {
  const db = getServerSupabase();
  let enviados = 0;
  for (const d of estado.demonstrativos.filter((d) => d.tipo === 'hospital' && !d.exemplo && !d.contestacao_aberta && !pagamentoIntegral(d)).slice(0, 50)) {
    const h = estado.hospitais.find((h) => h.id === d.hospital_id && h.cobrar_auto && !h.exemplo);
    if (!h || !emailCobrancaAutomatica(h) || !d.conferencia_hospitalar?.divergencia || d.conferencia_documental
      || demonstrativoTemCirurgiaPendente(d, estado.cirurgias, hoje)
      || diasEntre(d.recebido_em, hoje) < (h.cobrar_tolerancia ?? 1)) continue;
    const r = await db.from('medico_outbox').select('id,acao,rodada,status,enviado_em')
      .eq('user_id', userId).eq('demonstrativo_id', d.id).eq('acao', 'cobranca_divergencia');
    if (r.error) throw new Error('[medico/outbox] histórico de divergências indisponível');
    const anteriores = (r.data ?? []) as Historico[];
    const rodada = rodadaDeEnvio(anteriores, h.cobrar_intervalo ?? 7, h.cobrar_limite ?? 3, hoje);
    if (!rodada || await respostaEmRevisao(userId, anteriores)) continue;
    const resultado = await enviarPelaFila(userId, d.id, 'cobranca_divergencia', rodada, replyTo, async () => {
      const { carregarEstado } = await import('./service');
      const atual = await carregarEstado(userId);
      const nota = atual.demonstrativos.find((item) => item.id === d.id);
      const hospital = atual.hospitais.find((item) => item.id === h.id && item.cobrar_auto && !item.exemplo);
      if (!nota || !hospital || nota.contestacao_aberta || pagamentoIntegral(nota) ||
        demonstrativoTemCirurgiaPendente(nota, atual.cirurgias, hoje) ||
        rodada > (hospital.cobrar_limite ?? 3) || await respostaEmRevisao(userId, anteriores)) return null;
      const confirmado = nota.conferencia_hospitalar?.divergencia;
      if (!confirmado || nota.conferencia_documental) return null;
      return { para: emailCobrancaAutomatica(hospital), assunto: 'Conferência de demonstrativo',
        corpo: `Olá. Poderiam esclarecer a seguinte pendência no demonstrativo de ${nota.referencia || nota.recebido_em}: ${motivosDivergencia[confirmado.motivo]}? Responda por este mesmo e-mail. Obrigado.`,
        conferirAntesDoSmtp: async () => {
          const atualizada = await demonstrativoDoUsuario(userId, d.id);
          return !!atualizada && atualizada.d.conferencia_hospitalar?.divergencia?.confirmado_em === confirmado.confirmado_em;
        },
      };
    });
    if (resultado === 'enviado' && ++enviados >= 5) break;
  }
  return enviados;
}

export async function encaminharNota(userId: string, id: string, manual?: {
  replyTo: string; corpo?: string; anexo?: MensagemOutbox['anexo'];
}, autorizado = false) {
  const replyTo = aliasDoMedico(userId) || manual?.replyTo || '';
  return enviarPelaFila(userId, id, 'envio_nota', 1, replyTo, async () => {
    if (!manual) return prepararEncaminhamentoComEvidencia(userId, id, autorizado);
    const atual = await demonstrativoDoUsuario(userId, id);
    if (!atual || atual.d.exemplo || atual.hospital.exemplo || atual.d.tipo !== 'hospital' || atual.d.conferencia_documental || !atual.d.nota_emitida_em ||
      !atual.d.nota_numero || atual.d.nota_enviada_em || atual.d.contestacao_aberta) return null;
    const anexo = manual.anexo ?? await notaGuardada(userId, id);
    if (!anexo) return null;
    const mensagem = envioDaNota(atual.d, atual.hospital, { medico_nome: '' } as Estado['config']);
    return { ...mensagem, anexo, corpo: manual?.corpo?.trim().slice(0, 20_000) || mensagem.corpo };
  }, { manual: !!manual, autorizado });
}

export async function executarFluxoEmail(userId: string, estado: Estado, dataDeReferencia?: string) {
  const resultado = { encaminhadas: 0, autorizadas: 0, lembretes: 0, cobrancas: 0, demonstrativos: 0, divergencias: 0, revisoes: 0 };
  const fiscal = financeiraHabilitada('envio_nota') && verificadorFiscalConfigurado();
  const autorizado = financeiraHabilitada('envio_autorizado');
  const lembrete = financeiraHabilitada('lembrete_contador');
  const cobranca = financeiraHabilitada('cobranca_pagamento');
  const solicitarDemonstrativo = financeiraHabilitada('cobranca_demonstrativo');
  const questionarDivergencia = financeiraHabilitada('cobranca_divergencia');
  if (!medicoEhPiloto(userId) || ![fiscal, autorizado, lembrete, cobranca, solicitarDemonstrativo, questionarDivergencia].some(Boolean)) return resultado;
  const db = getServerSupabase();
  const replyTo = aliasDoMedico(userId);
  const [perfil, acesso, config] = await Promise.all([
    db.from('profiles_with_email').select('email,super_admin').eq('id', userId).maybeSingle(),
    db.from('profiles').select('area_medica').eq('id', userId).maybeSingle(),
    db.from('medico_automacao_config').select('estado').eq('user_id', userId).maybeSingle(),
  ]);
  if (!replyTo || !perfil.data || !acesso.data || config.data?.estado !== 'ativa' ||
    !areaMedicaLiberada(perfil.data.email, perfil.data.super_admin, acesso.data.area_medica)) return resultado;
  const hoje = dataDeReferencia ?? await diaFinanceiro();
  await revisarEnviosInterrompidos(userId);
  const candidatas = estado.demonstrativos.filter((d) => !d.exemplo && d.tipo === 'hospital' && d.nota_emitida_em
    && !d.nota_enviada_em && !d.contestacao_aberta);
  const evidencias = fiscal || autorizado ? await evidenciasDeNotas(userId, candidatas.map((d) => d.id)) : [];
  const envios = new Map(evidencias.map((e) => [e.demonstrativo_id, e]));

  let processados = 0;
  for (const d of estado.demonstrativos) {
    if (processados >= 15) break;
    if (d.exemplo || d.tipo !== 'hospital' || demonstrativoTemCirurgiaPendente(d, estado.cirurgias, hoje)) continue;
    const h = estado.hospitais.find((item) => item.id === d.hospital_id && !item.exemplo);
    if (!h) continue;
    const evidencia = envios.get(d.id);
    const envioAutorizado = autorizado && evidencia?.modo === 'manual' && !!evidencia.destinatario_autorizado;
    if (envioAutorizado || (fiscal && evidencia?.modo === 'independente' && h.encaminhar_nota_auto && d.chave_fiscal)) {
      processados++;
      if (await encaminharNota(userId, d.id, undefined, envioAutorizado) === 'enviado') {
        if (envioAutorizado) resultado.autorizadas++;
        else resultado.encaminhadas++;
      }
      continue;
    }
    const atrasoContador = lembrete && h.lembrete_contador_auto && !d.contestacao_aberta && !d.nota_emitida_em &&
      !d.nota_numero && d.nota_pedida_em && await lembreteDoContadorPermitido(userId, d, h, estado.config.contador_email, hoje);
    const deveriaConferirPagamento = cobranca && h.cobrar_auto && d.nota_enviada_em && !pagamentoIntegral(d) &&
      (!d.vencimento_em || d.vencimento_em < hoje);
    const vencimento = d.conferencia_hospitalar?.pagamento?.vencimento;
    const atrasoPagamento = deveriaConferirPagamento && !!vencimento && vencimento === d.vencimento_em
      && !!emailCobrancaAutomatica(h) && diasEntre(vencimento, hoje) >= (h.cobrar_tolerancia ?? 1);
    if (deveriaConferirPagamento && !atrasoPagamento && (!vencimento || vencimento !== d.vencimento_em || !emailCobrancaAutomatica(h))) {
      resultado.revisoes++;
    }
    if (!atrasoContador && !atrasoPagamento) continue;
    const acao = atrasoPagamento ? 'cobranca_pagamento' : 'lembrete_contador';
    const { data, error } = await db.from('medico_outbox').select('id,acao,rodada,status,enviado_em')
      .eq('user_id', userId).eq('demonstrativo_id', d.id).eq('acao', acao);
    if (error) throw new Error('[medico/outbox] histórico indisponível');
    const historico = (data ?? []) as Historico[];
    const limite = atrasoPagamento ? h.cobrar_limite ?? 3 : h.contador_limite ?? 2;
    const rodada = rodadaDeEnvio(historico, atrasoPagamento ? h.cobrar_intervalo ?? 7 : h.contador_intervalo ?? 7, limite, hoje);
    if (!rodada) {
      if (historico.some((item) => ['revisao', 'falhou'].includes(item.status) ||
        (item.status === 'enviado' && item.rodada >= limite))) resultado.revisoes++;
      continue;
    }
    if (atrasoPagamento) {
      const saldo = await db.rpc('saldo_cobravel_medico', { p_user_id: userId, p_nota: d.id });
      if (saldo.error || !(Number(saldo.data) > 0)) { resultado.revisoes++; continue; }
    }
    processados++;
    const envio = await enviarPelaFila(userId, d.id, acao, rodada, replyTo, async () => {
      const { carregarEstado } = await import('./service');
      const [atual, baseAtual] = await Promise.all([demonstrativoDoUsuario(userId, d.id), carregarEstado(userId)]);
      if (!atual || atual.d.contestacao_aberta || atual.hospital.exemplo || atual.d.exemplo ||
        demonstrativoTemCirurgiaPendente(atual.d, baseAtual.cirurgias, await diaFinanceiro())) return null;
      if (acao === 'lembrete_contador') {
        if (!atual.hospital.lembrete_contador_auto || atual.d.nota_emitida_em || atual.d.nota_numero ||
          !atual.d.nota_pedida_em || rodada > (atual.hospital.contador_limite ?? 2) ||
          diasEntre(atual.d.nota_pedida_em, hoje) < (atual.hospital.contador_prazo ?? 3)) return null;
        const destino = baseAtual.config.contador_email;
        const pedido = await lembreteDoContadorPermitido(userId, atual.d, atual.hospital, destino, hoje);
        if (!pedido) return null;
        return { para: destino, assunto: 'Lembrete de emissão de nota fiscal',
          corpo: `A nota referente a ${atual.hospital.nome} (${atual.d.referencia || atual.d.recebido_em}) segue pendente. Responda com a nota quando estiver disponível.`,
          emRespostaA: `<${pedido}@2bsupply.ia.br>`,
          conferirAntesDoSmtp: async () => {
            const ultima = await demonstrativoDoUsuario(userId, d.id);
            return !!ultima && !!await lembreteDoContadorPermitido(userId, ultima.d, ultima.hospital, destino, hoje);
          },
        };
      }
      if (rodada > (atual.hospital.cobrar_limite ?? 3)) return null;
      const saldo = await db.rpc('saldo_cobravel_medico', { p_user_id: userId, p_nota: d.id });
      if (saldo.error || !(Number(saldo.data) > 0)) return null;
      const formatado = Number(saldo.data).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
      return {
        para: emailCobrancaAutomatica(atual.hospital),
        assunto: `Pagamento da nota ${atual.d.nota_numero || atual.d.referencia}`,
        saldoCentavos: Math.round(Number(saldo.data) * 100),
        corpo: `Olá. A nota ${atual.d.nota_numero || atual.d.referencia} tem saldo pendente de ${formatado}.\n\n` +
          'Poderiam confirmar a previsão de pagamento? Se o pagamento já ocorreu, responda a este e-mail para conferência. Obrigado.',
      };
    });
    if (envio === 'enviado') {
      if (atrasoPagamento) resultado.cobrancas++;
      else resultado.lembretes++;
    }
  }
  if (estado.cirurgias.length < 2000 && estado.demonstrativos.length < 500) {
    if (solicitarDemonstrativo) {
      const demonstrativos = await cobrarDemonstrativos(userId, estado, hoje, replyTo);
      resultado.demonstrativos += demonstrativos.enviados;
      resultado.revisoes += demonstrativos.revisoes;
    }
    if (questionarDivergencia) resultado.divergencias += await pedirEsclarecimento(userId, estado, hoje, replyTo);
  } else if (cobranca) {
    resultado.revisoes++;
  }
  return resultado;
}
