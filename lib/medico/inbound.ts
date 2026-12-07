import { NextResponse } from 'next/server';

import { getServerSupabase } from '@/lib/db/supabase';
import { fetchInboundEmailEnvelope, inboundDomain } from '@/lib/email/inbound';

import { ehConfirmacaoDoGmail, textoDaConfirmacaoGmail } from './gmail';
import { userIdDoAliasMedico } from './integracoes';
import { registrarEntrada } from './service';
import { remetenteAutenticado } from './remetente';
import { cabecalhosDeResposta } from './correlacao-email';
import { medicoEhPiloto } from './pilotos';

// E-mail de entrada da Área Médica (sub-projeto 101). O Resend entrega todos
// os e-mails recebidos no mesmo webhook; as rotas de inbound que já existem
// (Equalizador e Proc2Pay) chamam esta função DEPOIS de conferir a assinatura.
// Se o destinatário é o endereço de um médico, o e-mail vira uma entrada para
// ele conferir; senão devolve null e a rota segue o caminho dela.

type DadosDoEmail = {
  email_id?: string;
  from?: string;
  to?: string[];
  received_for?: string[];
  subject?: string;
  attachments?: { id: string; filename?: string; content_type?: string }[];
};

export async function tratarEmailDaAreaMedica(data: DadosDoEmail | undefined): Promise<NextResponse | null> {
  const direto = userIdDoAliasMedico(data?.to);
  // Um destinatário direto no domínio de entrada pode pertencer ao Comprador
  // ou ao Proc2Pay. Nesse caso a rota original mantém a precedência.
  const dominio = inboundDomain()?.toLowerCase();
  const temDestinoDaPlataforma = data?.to?.some((endereco) =>
    endereco.trim().toLowerCase().replace(/>$/, '').endsWith(`@${dominio}`));
  const userId = direto ?? (temDestinoDaPlataforma ? null : userIdDoAliasMedico(data?.received_for));
  if (!userId || !data?.email_id) return null;

  const db = getServerSupabase();
  const { data: hospital, error: erroHospital } = await db.from('medico_hospitais').select('id').eq('user_id', userId).limit(1).maybeSingle();
  if (erroHospital) {
    console.error('[medico/inbound] consulta do hospital falhou:', erroHospital.code);
    return NextResponse.json({ error: 'lookup_failed' }, { status: 500 });
  }
  if (!hospital) return NextResponse.json({ ok: true, no_user: true });

  const { data: existente, error: erroEntrada } = await db.from('medico_entradas').select('id')
    .eq('user_id', userId).eq('canal', 'email').eq('origem_id', data.email_id).maybeSingle();
  if (erroEntrada) {
    console.error('[medico/inbound] consulta da entrada falhou:', erroEntrada.code);
    return NextResponse.json({ error: 'lookup_failed' }, { status: 500 });
  }
  if (existente) return NextResponse.json({ ok: true, deduped: true });

  const email = await fetchInboundEmailEnvelope(data.email_id, data.attachments);
  if (!direto && userIdDoAliasMedico(email.receivedFor ?? undefined) !== userId) return null;
  const { text, html, attachments } = email;
  const verificado = remetenteAutenticado(userId, email);
  const confirmacao = ehConfirmacaoDoGmail(verificado ?? undefined);
  const texto = confirmacao ? textoDaConfirmacaoGmail(text, html).slice(0, 4000) : text;
  if (!texto && confirmacao) return NextResponse.json({ ok: true, empty: true });

  const gravada = await registrarEntrada(userId, {
    canal: 'email',
    origem_id: data.email_id,
    remetente: data.from ?? '',
    assunto: data.subject ?? (confirmacao ? 'Confirmação de encaminhamento do Gmail' : ''),
    texto,
    // A confirmação aparece em Integrações e já entra tratada na caixa médica.
    ...(confirmacao ? { tratado_em: new Date().toISOString() } : {
      anexos_resend: attachments, processar_em: medicoEhPiloto(userId) ? new Date().toISOString() : null, remetente_verificado: verificado,
      cabecalhos: verificado ? cabecalhosDeResposta(email.headers, email.messageId) : undefined,
    }),
  });
  if (!gravada) return NextResponse.json({ error: 'persist_failed' }, { status: 500 });
  return NextResponse.json({ ok: true, area_medica: true, ...(confirmacao ? { gmail_confirmation: true } : {}) });
}
