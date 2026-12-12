import { randomUUID } from 'node:crypto';
import nodemailer from 'nodemailer';
import { getServerSupabase } from '@/lib/db/supabase';
import { getEmailConfigStatus } from '@/lib/email/client';
import { areaMedicaLiberada } from './acesso';
import { demonstrativoTemCirurgiaPendente } from './agenda';
import { demonstrativoDoUsuario, carregarEstado, RegraMedica } from './service';
import { aliasDoMedico } from './integracoes';
import { pedidoDeNota, type Mensagem } from './mensagens';
import { medicoEhPiloto } from './pilotos';
import { empresaMedicaCompleta, hospitalFiscalmenteCompleto } from './identificacao-fiscal';
import { normalizarCnpj } from '@/lib/validators/cnpj';
import { financeiraHabilitada } from './controles-financeiros';
import { agoraFinanceiro, diaFinanceiro } from './relogio-financeiro';
import { demonstrativoAptoParaNota, origemLiberadaParaContador } from './nota-contador';

const valido = (email: string) => /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email);
const cobrancaDeNota = (acao: AcaoOutbox) => acao === 'cobranca_pagamento' || acao === 'cobranca_divergencia';

function envioPermitido(userId: string, acao: AcaoOutbox, manual: boolean, autorizado = false) {
  if (manual) return acao === 'pedido_nota' || acao === 'envio_nota' || acao === 'cobranca_demonstrativo';
  return medicoEhPiloto(userId) && financeiraHabilitada(acao === 'envio_nota' && autorizado ? 'envio_autorizado' : acao);
}

async function identificacaoDoDespacho(userId: string, id: string, acao: AcaoOutbox) {
  const [nota, config] = await Promise.all([
    demonstrativoDoUsuario(userId, id),
    getServerSupabase().from('medico_config').select('empresa_nome, empresa_cnpj, contador_email').eq('user_id', userId).maybeSingle(),
  ]);
  if (!nota || nota.d.tipo !== 'hospital' || nota.d.exemplo || nota.hospital.exemplo || config.error || !config.data
    || !empresaMedicaCompleta(config.data) || !hospitalFiscalmenteCompleto(nota.hospital)) return null;
  if (acao === 'lembrete_contador' && (!nota.hospital.lembrete_contador_auto || nota.d.nota_emitida_em || nota.d.nota_numero || nota.d.contestacao_aberta)) return null;
  const destino = (acao === 'envio_nota'
    ? nota.hospital.email_notas || nota.hospital.email_financeiro || nota.hospital.email
    : config.data.contador_email).trim().toLowerCase();
  return {
    destino,
    emitente: normalizarCnpj(config.data.empresa_cnpj),
    empresa: config.data.empresa_nome.trim(),
    tomador: normalizarCnpj(nota.hospital.cnpj ?? ''),
    hospital: nota.hospital.razao_social?.trim(),
  };
}

async function enviarPedido(userId: string, id: string, manual?: { corpo?: string }, hoje?: string) {
  const db = getServerSupabase();
  const dia = hoje ?? await diaFinanceiro();
  const [nota, { config, cirurgias }, reset] = await Promise.all([
    demonstrativoDoUsuario(userId, id), carregarEstado(userId),
    db.from('medico_reinicializacoes').select('id').eq('user_id', userId)
      .in('status', ['preparando', 'backup_concluido', 'limpando_arquivos']).limit(1),
  ]);
  if (reset.error || reset.data?.length) throw new RegraMedica('Aguarde a verificação dos dados antes de enviar.');
  if (!nota || nota.d.exemplo || nota.d.tipo !== 'hospital' || nota.hospital.exemplo ||
    nota.d.nota_emitida_em || nota.d.nota_pedida_em || nota.d.nota_numero || nota.d.valor_total <= 0 ||
    demonstrativoTemCirurgiaPendente(nota.d, cirurgias, dia) ||
    (!manual && !nota.hospital.pedido_nota_automatico)) return 'ignorado';
  if (!manual && (!demonstrativoAptoParaNota(nota.d, cirurgias, dia) || !await origemLiberadaParaContador(userId, nota.d))) return 'ignorado';
  const { hasKey, isSandboxFrom } = getEmailConfigStatus();
  const replyTo = aliasDoMedico(userId) || (manual ? config.medico_email.trim() : '');
  const mensagem = pedidoDeNota(nota.d, nota.hospital, config, !!manual);
  if (!hasKey || isSandboxFrom || !valido(mensagem.para.trim()) || !valido(replyTo)) {
    throw new RegraMedica('Confira SMTP, e-mail do contador e endereço de resposta.');
  }
  return enviarPelaFila(userId, id, 'pedido_nota', 1, replyTo, async () => {
    const [atual, cadastro] = await Promise.all([demonstrativoDoUsuario(userId, id), carregarEstado(userId)]);
    if (!atual || atual.d.nota_pedida_em || atual.d.nota_emitida_em ||
      demonstrativoTemCirurgiaPendente(atual.d, cadastro.cirurgias, dia) ||
      (!manual && !atual.hospital.pedido_nota_automatico)) return null;
    const pronta = pedidoDeNota(atual.d, atual.hospital, cadastro.config, !!manual);
    return {
      ...pronta,
      corpo: manual?.corpo?.trim().slice(0, 20_000) || pronta.corpo,
      ...(!manual ? { conferirAntesDoSmtp: async () => {
        const [ultima, base] = await Promise.all([demonstrativoDoUsuario(userId, id), carregarEstado(userId)]);
        return !!ultima?.hospital.pedido_nota_automatico && !ultima.d.nota_pedida_em && !ultima.d.nota_emitida_em
          && !ultima.d.nota_numero && !ultima.d.nota_enviada_em
          && demonstrativoAptoParaNota(ultima.d, base.cirurgias, await diaFinanceiro())
          && await origemLiberadaParaContador(userId, ultima.d)
          && pedidoDeNota(ultima.d, ultima.hospital, base.config, false).corpo === pronta.corpo;
      } } : {}),
    };
  }, { manual: !!manual });
}

export type AcaoOutbox = 'pedido_nota' | 'envio_nota' | 'lembrete_contador' | 'cobranca_pagamento' | 'cobranca_demonstrativo' | 'cobranca_divergencia';
export type MensagemOutbox = Mensagem & {
  cirurgiasSemDemonstrativo?: string[];
  anexo?: { nome: string; buf: Buffer; mime: string };
  emRespostaA?: string;
  cc?: string;
  saldoCentavos?: number;
  conferirAntesDoSmtp?: () => Promise<boolean>;
};

export async function revisarEnviosInterrompidos(userId: string) {
  if (!medicoEhPiloto(userId)) return;
  const agora = await agoraFinanceiro();
  const expirados = await getServerSupabase().from('medico_outbox').update({ status: 'revisao' }).eq('user_id', userId)
    .eq('status', 'processando').lt('iniciado_em', new Date(agora.getTime() - 10 * 60_000).toISOString());
  if (expirados.error) throw new RegraMedica('Não foi possível revisar os envios interrompidos.');
}

export async function enviarPelaFila(
  userId: string, alvo: string | { hospital_id: string; referencia: string }, acao: AcaoOutbox, rodada: number, replyTo: string,
  preparar: () => Promise<MensagemOutbox | null>,
  { manual = false, autorizado = false } = {},
) {
  if (!envioPermitido(userId, acao, manual, autorizado)) return 'ignorado';
  const db = getServerSupabase();
  const { from, hasKey, isSandboxFrom } = getEmailConfigStatus();
  if (!hasKey || isSandboxFrom || !valido(replyTo)) return 'ignorado';
  const fiscal = !manual && (acao === 'pedido_nota' || (acao === 'envio_nota' && !autorizado) || acao === 'lembrete_contador');
  if (fiscal && typeof alvo !== 'string') return 'ignorado';
  const identificacao = fiscal && typeof alvo === 'string' ? await identificacaoDoDespacho(userId, alvo, acao) : null;
  if (fiscal && !identificacao) return 'ignorado';
  const escopo = typeof alvo === 'string' ? { demonstrativo_id: alvo } : alvo;
  const inscricao = await db.from('medico_outbox').upsert({
    user_id: userId, ...escopo, acao, rodada,
  }, { onConflict: typeof alvo === 'string' ? 'user_id,demonstrativo_id,acao,rodada' : 'user_id,hospital_id,referencia,acao,rodada', ignoreDuplicates: true });
  if (inscricao.error) throw new RegraMedica('Não foi possível reservar a solicitação.');
  const consulta = db.from('medico_outbox').select('id, tentativas').eq('user_id', userId);
  const alvoConsulta = typeof alvo === 'string' ? consulta.eq('demonstrativo_id', alvo)
    : consulta.eq('hospital_id', alvo.hospital_id).eq('referencia', alvo.referencia);
  const atual = await alvoConsulta.eq('acao', acao).eq('rodada', rodada).eq('status', 'pendente')
    .lte('proxima_em', 'now').maybeSingle();
  if (atual.error) throw new RegraMedica('Não foi possível consultar a fila.');
  if (!atual.data) return 'ignorado';
  const anteriores = Number(atual.data.tentativas);
  const tentativas = anteriores + 1;
  const reservaToken = randomUUID();
  const reserva = await db.from('medico_outbox').update({
    status: 'processando', iniciado_em: 'now', reserva_token: reservaToken, tentativas,
    ...(acao === 'cobranca_demonstrativo' ? { cobranca_manual: manual } : {}),
  }).eq('id', atual.data.id).eq('user_id', userId).eq('status', 'pendente')
    .eq('tentativas', atual.data.tentativas).select('id').maybeSingle();
  if (reserva.error) throw new RegraMedica('Não foi possível reservar o envio.');
  if (!reserva.data) return 'ignorado';

  const id = reserva.data.id;
  const atualizarReserva = (dados: Record<string, unknown>) => db.from('medico_outbox').update(dados)
    .eq('id', id).eq('user_id', userId).eq('status', 'processando').eq('reserva_token', reservaToken);
  const devolverReserva = async () => atualizarReserva({
    status: 'pendente', tentativas: anteriores, iniciado_em: null, reserva_token: null, destinatario: null,
    ...(acao === 'envio_nota' ? { modo_envio_nota: null } : {}),
    proxima_em: new Date((await agoraFinanceiro()).getTime() + 3600_000).toISOString(),
  });
  const tentativa = { p_user_id: userId, p_id: id, p_reserva: reservaToken };
  const mensagem = await preparar();
  if (!envioPermitido(userId, acao, manual, autorizado)) {
    const { error } = await devolverReserva();
    if (error) throw new RegraMedica('Não foi possível devolver a reserva à fila.');
    return 'ignorado';
  }
  if (!mensagem || !valido(mensagem.para.trim())) {
    const { error } = cobrancaDeNota(acao)
      ? await db.rpc('autorizar_despacho_cobranca_medica', { ...tentativa, p_destinatario: null, p_saldo_centavos: null })
      : await devolverReserva();
    if (error) throw new RegraMedica('Não foi possível devolver a reserva à fila.');
    return 'ignorado';
  }
  const destino = mensagem.para.trim().toLowerCase();
  if (cobrancaDeNota(acao)) {
    const { data, error } = await db.rpc('autorizar_despacho_cobranca_medica', {
      ...tentativa, p_destinatario: destino, p_saldo_centavos: mensagem.saldoCentavos ?? null,
    });
    if (error) throw new RegraMedica('Não foi possível conferir a cobrança antes do envio.');
    if (!data) return 'ignorado';
  } else if (acao === 'cobranca_demonstrativo') {
    const { data, error } = await db.rpc('autorizar_cobranca_agenda_medica', {
      ...tentativa, p_destinatario: destino, p_cirurgias: mensagem.cirurgiasSemDemonstrativo ?? [],
    });
    if (error || !data) {
      const devolvida = await devolverReserva();
      if (error || devolvida.error) throw new RegraMedica('Não foi possível conferir os procedimentos antes do envio.');
      return 'ignorado';
    }
  } else {
    const modo = manual ? 'manual_imediato' : autorizado ? 'autorizado' : 'independente';
    const salvo = await atualizarReserva({
      destinatario: destino, ...(acao === 'envio_nota' ? { modo_envio_nota: modo } : {}),
    }).select('id').maybeSingle();
    if (salvo.error) throw new RegraMedica('Não foi possível registrar o destinatário.');
    if (!salvo.data) return 'ignorado';
  }
  if (mensagem.conferirAntesDoSmtp && !await mensagem.conferirAntesDoSmtp().catch(() => false)) {
    const { error } = cobrancaDeNota(acao)
      ? await db.rpc('reagendar_cobranca_medica', { ...tentativa, p_proxima: 'now', p_contar_tentativa: false })
      : await devolverReserva();
    if (error) throw new RegraMedica('Não foi possível devolver o encaminhamento à fila.');
    return 'ignorado';
  }
  if (identificacao && typeof alvo === 'string') {
    const atual = await identificacaoDoDespacho(userId, alvo, acao).catch(() => null);
    if (!atual || atual.destino !== destino || JSON.stringify(atual) !== JSON.stringify(identificacao)) {
      const { error } = await devolverReserva();
      if (error) throw new RegraMedica('Não foi possível devolver a reserva fiscal à fila.');
      return 'ignorado';
    }
  }
  if (!envioPermitido(userId, acao, manual, autorizado)) {
    const { error } = cobrancaDeNota(acao)
      ? await db.rpc('reagendar_cobranca_medica', { ...tentativa, p_proxima: 'now', p_contar_tentativa: false })
      : await devolverReserva();
    if (error) throw new RegraMedica('Não foi possível devolver a reserva à fila.');
    return 'ignorado';
  }
  if (!manual && acao !== 'envio_nota') {
    const agenda = await db.from('medico_automacao_config').select('estado').eq('user_id', userId).maybeSingle();
    if (agenda.error || agenda.data?.estado !== 'ativa') {
      const { error } = cobrancaDeNota(acao)
        ? await db.rpc('reagendar_cobranca_medica', { ...tentativa, p_proxima: 'now', p_contar_tentativa: false })
        : await devolverReserva();
      if (error) throw new RegraMedica('Não foi possível devolver a reserva à fila.');
      return 'ignorado';
    }
  }
  const porta = Number(process.env.SMTP_PORT ?? 587);
  const smtp = nodemailer.createTransport({
    host: process.env.SMTP_HOST, port: porta, secure: porta === 465, requireTLS: porta !== 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD },
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000,
  });
  let provedorId: string;
  try {
    const info = await smtp.sendMail({
      to: mensagem.para.trim(), from, replyTo, cc: mensagem.cc, subject: `${mensagem.assunto} [2B-${reserva.data.id}]`,
      messageId: `<${reserva.data.id}@2bsupply.ia.br>`,
      text: mensagem.corpo,
      attachments: mensagem.anexo ? [{ filename: mensagem.anexo.nome, content: mensagem.anexo.buf, contentType: mensagem.anexo.mime }] : undefined,
      inReplyTo: mensagem.emRespostaA,
    });
    provedorId = info.messageId;
  } catch (error) {
    const codigo = Number((error as { responseCode?: number } | null)?.responseCode);
    // Um timeout ou queda de conexão pode ocorrer após o aceite do SMTP.
    // Nesses casos, reenviar sozinho pode duplicar a mensagem.
    const temporario = codigo >= 400 && codigo < 500;
    const definitivo = codigo >= 500 && codigo < 600;
    const reagendar = temporario && tentativas < 3;
    const proxima = reagendar ? new Date((await agoraFinanceiro()).getTime() + tentativas * 60 * 60_000).toISOString() : 'now';
    const falha = reagendar && cobrancaDeNota(acao)
      ? await db.rpc('reagendar_cobranca_medica', { ...tentativa, p_proxima: proxima, p_contar_tentativa: true })
      : await atualizarReserva({ status: reagendar ? 'pendente' : temporario || definitivo ? 'falhou' : 'revisao', proxima_em: proxima });
    if (falha.error) throw new RegraMedica('Confira o histórico antes de reenviar a solicitação.');
    return 'falhou';
  }
  const registro = await db.rpc(acao === 'pedido_nota' ? 'confirmar_pedido_nota_medico' : 'confirmar_envio_outbox_medico', {
    p_user_id: userId, p_id: reserva.data.id, p_provedor_id: provedorId,
  });
  if (registro.error || !registro.data) throw new RegraMedica('Confira o histórico antes de reenviar a solicitação.');
  return 'enviado';
}

export async function pedirNotaHospitalAgora(userId: string, id: string, corpo?: string) {
  if (await enviarPedido(userId, id, { corpo }) !== 'enviado') {
    throw new RegraMedica('A solicitação já existe ou precisa de revisão. Confira o histórico antes de reenviar.');
  }
}

export async function executarPedidosDeNota(userId: string, estado: Awaited<ReturnType<typeof carregarEstado>>) {
  if (!envioPermitido(userId, 'pedido_nota', false)) return 0;
  const db = getServerSupabase();
  const [perfil, acesso] = await Promise.all([
    db.from('profiles_with_email').select('email, super_admin').eq('id', userId).maybeSingle(),
    db.from('profiles').select('area_medica').eq('id', userId).maybeSingle(),
  ]);
  if (!perfil.data || !acesso.data || !areaMedicaLiberada(perfil.data.email, perfil.data.super_admin, acesso.data.area_medica)) return 0;
  await revisarEnviosInterrompidos(userId);
  const hoje = await diaFinanceiro();
  const fila = await db.from('medico_outbox').select('demonstrativo_id,status').eq('user_id', userId).eq('acao', 'pedido_nota');
  if (fila.error) throw new RegraMedica('Não foi possível consultar as solicitações existentes.');
  const bloqueadas = new Set((fila.data ?? []).filter((item) =>
    item.status !== 'pendente').map((item) => item.demonstrativo_id));
  const hospitais = new Set(estado.hospitais.filter((h) => h.pedido_nota_automatico && !h.exemplo).map((h) => h.id));
  const notas = estado.demonstrativos.filter((d) => !d.exemplo && d.tipo === 'hospital' && hospitais.has(d.hospital_id) &&
    !bloqueadas.has(d.id) && !d.nota_pedida_em && !d.nota_emitida_em && !d.nota_numero && d.valor_total > 0 &&
    demonstrativoAptoParaNota(d, estado.cirurgias, hoje));
  let enviados = 0;
  let selecionadas = 0;
  for (const nota of notas) {
    if (selecionadas >= 5) break;
    if (!await origemLiberadaParaContador(userId, nota)) continue;
    selecionadas++;
    try {
      if (await enviarPedido(userId, nota.id, undefined, hoje) === 'enviado') enviados++;
    } catch (erro) {
      if (!(erro instanceof RegraMedica)) throw erro;
    }
  }
  return enviados;
}
