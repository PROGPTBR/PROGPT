import { NextResponse } from 'next/server';
import { z } from 'zod';

import { medicoOuErro } from '@/lib/medico/acesso-servidor';
import { marcarEntradasTratadas } from '@/lib/medico/service';
import { processarDocumentoSobDemanda } from '@/lib/medico/processar-documentos';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const Body = z.object({ ids: z.array(z.string().uuid()).min(1).max(400) });
const Reprocessar = z.object({ id: z.string().uuid() });

export async function PATCH(req: Request) {
  const u = await medicoOuErro();
  if (u instanceof NextResponse) return u;
  const body = Reprocessar.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: 'invalid_body', message: 'Pedido inválido.' }, { status: 400 });
  try {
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
