import { NextResponse } from 'next/server';

import { getServerSupabase } from '@/lib/db/supabase';
import { fetchInboundEmailEnvelope } from '@/lib/email/inbound';

import { ehConfirmacaoDoGmail, textoDaConfirmacaoGmail } from './gmail';
import { userIdDoAliasMedico } from './integracoes';
import { registrarEntrada } from './service';
import { remetenteAutenticado } from './remetente';

// E-mail de entrada da Área Médica (sub-projeto 101). O Resend entrega todos
// os e-mails recebidos no mesmo webhook; as rotas de inbound que já existem
// (Equalizador e Proc2Pay) chamam esta função DEPOIS de conferir a assinatura.
// Se o destinatário é o endereço de um médico, o e-mail vira uma entrada para
// ele conferir; senão devolve null e a rota segue o caminho dela.

type DadosDoEmail = {
  email_id?: string;
  from?: string;
  to?: string[];
  subject?: string;
  attachments?: { id: string; filename?: string; content_type?: string }[];
};

export async function tratarEmailDaAreaMedica(data: DadosDoEmail | undefined): Promise<NextResponse | null> {
  const userId = userIdDoAliasMedico(data?.to);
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
      anexos_resend: attachments, processar_em: new Date().toISOString(), remetente_verificado: verificado,
    }),
  });
  if (!gravada) return NextResponse.json({ error: 'persist_failed' }, { status: 500 });
  return NextResponse.json({ ok: true, area_medica: true, ...(confirmacao ? { gmail_confirmation: true } : {}) });
}
