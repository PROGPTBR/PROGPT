import { NextResponse } from 'next/server';
import { z } from 'zod';

import { medicoOuErro } from '@/lib/medico/acesso-servidor';
import { marcarEntradasTratadas } from '@/lib/medico/service';
import { getServerSupabase } from '@/lib/db/supabase';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.object({ ids: z.array(z.string().uuid()).min(1).max(400) });
const Reprocessar = z.object({ id: z.string().uuid() });

export async function PATCH(req: Request) {
  const u = await medicoOuErro();
  if (u instanceof NextResponse) return u;
  const body = Reprocessar.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: 'invalid_body', message: 'Pedido inválido.' }, { status: 400 });
  const { data, error } = await getServerSupabase().from('medico_entradas')
    .update({ processar_em: new Date().toISOString(), tentativas: 0 })
    .eq('user_id', u.id).eq('id', body.data.id).eq('canal', 'email')
    .is('tratado_em', null).is('processar_em', null).select('id').maybeSingle();
  if (error) return NextResponse.json({ error: 'persist_failed', message: 'Não foi possível reagendar agora.' }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'unavailable', message: 'A entrada já está em processamento ou saiu da caixa de entrada.' }, { status: 409 });
  return NextResponse.json({ ok: true });
}

// POST /api/medico/entradas: marca como conferido o que chegou pelo grupo de
// WhatsApp ou por e-mail (sai da caixa de entrada).
export async function POST(req: Request) {
  const u = await medicoOuErro();
  if (u instanceof NextResponse) return u;
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: 'invalid_body', message: 'Pedido inválido.' }, { status: 400 });
  return (await marcarEntradasTratadas(u.id, body.data.ids))
    ? NextResponse.json({ ok: true })
    : NextResponse.json({ error: 'persist_failed', message: 'Não foi possível salvar agora.' }, { status: 500 });
}
