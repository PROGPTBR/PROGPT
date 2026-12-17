import { NextResponse } from 'next/server';
import { z } from 'zod';

import { medicoOuErro } from '@/lib/medico/acesso-servidor';
import { marcarEntradasTratadas } from '@/lib/medico/service';
import { processarDocumentoSobDemanda } from '@/lib/medico/processar-documentos';
import { getServerSupabase } from '@/lib/db/supabase';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const Body = z.object({ ids: z.array(z.string().uuid()).min(1).max(400) });
const Reprocessar = z.union([
  z.object({ id: z.string().uuid() }).strict(),
  z.object({ id: z.string().uuid(), hospital_id: z.string().uuid(), remetente: z.string().email().max(254),
    acao: z.enum(['autorizar', 'reprocessar']), confirmado: z.literal(true) }).strict(),
]);

export async function PATCH(req: Request) {
  const u = await medicoOuErro();
  if (u instanceof NextResponse) return u;
  const body = Reprocessar.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: 'invalid_body', message: 'Pedido inválido.' }, { status: 400 });
  try {
    if ('acao' in body.data) {
      const pedido = body.data;
      const { data, error } = await getServerSupabase().rpc('revisar_remetente_demonstrativo_medico', {
        p_user_id: u.id, p_entrada_id: pedido.id, p_hospital_id: pedido.hospital_id,
        p_remetente: pedido.remetente, p_acao: pedido.acao,
      });
      if (error) throw error;
      if (!data) return NextResponse.json({ error: 'unavailable', message: 'Confira o original, o hospital e o remetente. A entrada também pode ter sido atualizada.' }, { status: 409 });
      if (pedido.acao === 'autorizar') return NextResponse.json({ ok: true });
    }
    if (await processarDocumentoSobDemanda(u.id, body.data.id)) return NextResponse.json({ ok: true });
    return NextResponse.json({ error: 'unavailable', message: 'A entrada já está em processamento ou saiu da caixa de entrada.' }, { status: 409 });
  } catch {
    return NextResponse.json({ error: 'persist_failed', message: 'Não foi possível conferir o e-mail agora.' }, { status: 500 });
  }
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
