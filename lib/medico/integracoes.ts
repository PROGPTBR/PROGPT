import { getProfile } from '@/lib/auth';
import { getServerSupabase } from '@/lib/db/supabase';
import { getEmailConfigStatus } from '@/lib/email/client';
import { inboundDomain } from '@/lib/email/inbound';

import { btgConfigurado } from './btg';
import { obterAutomacao } from './automacao';
import { estadoDaInstancia, INSTANCIA_AVISOS, numeroLimpo, whatsappConfigurado } from './evolution';
import { carregarEstado } from './service';
import { medicoEhPiloto } from './pilotos';
import type { EstadoMedico, Integracoes } from './types';
import { financeiraHabilitada } from './controles-financeiros';
import { verificadorFiscalConfigurado } from './validacao-fiscal';
import { documentosAutomaticosHabilitados, validacaoFiscalAutomaticaHabilitada } from './controles-documentos';
import { controlesDoContadorConfigurados } from './nota-contador';

// O que está ligado no servidor para a Área Médica (sub-projeto 101), e o
// endereço de e-mail de entrada de cada médico.
//
//   medico-<userId sem hífens>@<RESEND_INBOUND_DOMAIN>
//
// O médico cria no e-mail dele um encaminhamento automático dos e-mails do
// hospital para esse endereço. Determinístico: não precisa de tabela.

export function aliasDoMedico(userId: string): string | null {
  const d = inboundDomain();
  return d ? `medico-${userId.replace(/-/g, '').toLowerCase()}@${d}` : null;
}

export function userIdDoAliasMedico(destinatarios: string[] | undefined): string | null {
  const dominio = inboundDomain()?.toLowerCase();
  if (!dominio) return null;
  for (const addr of destinatarios ?? []) {
    const valor = addr.trim();
    const email = /<([^<>]+)>$/.exec(valor)?.[1]?.trim() ?? valor;
    const m = /^medico-([0-9a-f]{32})@([^@\s]+)$/i.exec(email);
    if (!m || m[2]?.toLowerCase() !== dominio) continue;
    const h = m[1]!.toLowerCase();
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  return null;
}

export async function integracoesDe(userId: string): Promise<Integracoes> {
  const piloto = medicoEhPiloto(userId);
  const [profile, recebidos, whatsappAgenda, ultimoEmail] = await Promise.all([
    getProfile(userId).catch(() => null),
    // Já chegou algum e-mail (tratado ou não)? É o sinal de que o encaminhamento funciona.
    getServerSupabase()
      .from('medico_entradas')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('canal', 'email')
      // A confirmação do Gmail chega antes de o encaminhamento valer: não conta.
      .not('remetente', 'ilike', '%forwarding-noreply@google.com%')
      .then((r) => r.count ?? 0, () => 0),
    piloto && process.env.APP_ENV === 'production' && process.env.AREA_MEDICA_AVISOS !== 'false' && whatsappConfigurado()
      ? estadoDaInstancia(INSTANCIA_AVISOS, 1_200).then((status) => status === 'open').catch(() => false) : false,
    getServerSupabase().from('medico_entradas').select('autenticacao_consultada, remetente_verificado, tratado_em, leitura')
      .eq('user_id', userId).eq('canal', 'email').not('remetente', 'ilike', '%forwarding-noreply@google.com%')
      .order('recebido_em', { ascending: false }).limit(1).maybeSingle(),
  ]);
  const dominio = inboundDomain();
  const assinatura = !!process.env.RESEND_WEBHOOK_SECRET?.trim();
  const apiEntrada = !!process.env.RESEND_API_KEY?.trim();
  const configurado = !!dominio && assinatura && apiEntrada;
  const ultimo = ultimoEmail.data;
  const motivo = (ultimo?.leitura as { motivo?: string } | null)?.motivo ?? '';
  const email_estado: Integracoes['email_estado'] = !dominio && !assinatura && !apiEntrada ? 'nao_configurado'
    : !configurado ? 'configuracao_pendente'
    : ultimoEmail.error || /não foi possível recuperar ou processar/i.test(motivo) ? 'falha_processamento'
    : ultimo?.autenticacao_consultada && !ultimo.remetente_verificado ? 'falha_autenticacao'
    : recebidos > 0 ? 'operacional' : 'aguardando';
  return {
    whatsapp: whatsappConfigurado(),
    whatsapp_agenda: whatsappAgenda,
    email_envio: getEmailConfigStatus().hasKey,
    email_entrada: aliasDoMedico(userId),
    email_estado,
    super_admin: profile?.super_admin === true,
    btg: btgConfigurado(),
    email_recebido: recebidos > 0,
    faturamento_auto: piloto && (financeiraHabilitada('pedido_nota') || financeiraHabilitada('lembrete_contador')
      || financeiraHabilitada('envio_nota') || financeiraHabilitada('envio_autorizado')),
    validacao_fiscal: validacaoFiscalAutomaticaHabilitada(piloto),
    prontidao: {
      documentos: documentosAutomaticosHabilitados(userId, piloto),
      verificador: verificadorFiscalConfigurado(),
      contador: controlesDoContadorConfigurados(),
    },
    cobranca_auto: piloto && financeiraHabilitada('cobranca_pagamento'),
  };
}

export async function estadoCompleto(userId: string): Promise<EstadoMedico> {
  const [estado, canais] = await Promise.all([carregarEstado(userId), integracoesDe(userId)]);
  const integracoes = { ...canais, whatsapp_agenda: !!canais.whatsapp_agenda && !!numeroLimpo(estado.config.whatsapp_numero) };
  const automacao = await obterAutomacao(userId, { ...estado, integracoes }, integracoes);
  return { ...estado, integracoes, automacao };
}
