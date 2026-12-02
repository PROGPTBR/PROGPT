import { NextResponse } from 'next/server';

import { getServerSupabase } from '@/lib/db/supabase';
import { medicoOuErro } from '@/lib/medico/acesso-servidor';
import { lerConfirmacaoGmail, REMETENTE_CONFIRMACAO_GMAIL } from '@/lib/medico/gmail';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Código de confirmação do encaminhamento do Gmail que chegou no endereço de
// entrada do médico (o mais recente). A tela de Integrações mostra para ele
// copiar e colar no Gmail.

export async function GET() {
  const u = await medicoOuErro();
  if (u instanceof NextResponse) return u;
  const { data } = await getServerSupabase()
    .from('medico_entradas')
    .select('texto, recebido_em')
    .eq('user_id', u.id)
    .eq('canal', 'email')
    .ilike('remetente', `%${REMETENTE_CONFIRMACAO_GMAIL}%`)
    .order('recebido_em', { ascending: false })
    .limit(1)
    .maybeSingle();
  const resposta = data ? { ...lerConfirmacaoGmail(data.texto as string), recebido_em: data.recebido_em as string } : { codigo: null, link: null, recebido_em: null };
  return NextResponse.json(resposta, { headers: { 'Cache-Control': 'private, no-store' } });
}
