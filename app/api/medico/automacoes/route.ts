import { NextResponse } from 'next/server';
import { z } from 'zod';

import { medicoOuErro } from '@/lib/medico/acesso-servidor';
import { definirEstadoAutomacao, executarAutomacao } from '@/lib/medico/automacao';
import { estadoCompleto } from '@/lib/medico/integracoes';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const AcaoSchema = z.object({ acao: z.enum(['ativar', 'pausar']) });

async function usuario() {
  const u = await medicoOuErro();
  return u instanceof NextResponse ? u : u;
}

export async function GET() {
  const u = await usuario();
  if (u instanceof NextResponse) return u;
  const estado = await estadoCompleto(u.id);
  return NextResponse.json(estado.automacao, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function PATCH(req: Request) {
  const u = await usuario();
  if (u instanceof NextResponse) return u;
  const body = AcaoSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: 'invalid_body', message: 'Ação inválida.' }, { status: 400 });
  try {
    if (body.data.acao === 'ativar') {
      const antes = await estadoCompleto(u.id);
      if (!antes.automacao.agendador_disponivel) return NextResponse.json({ error: 'scheduler_unavailable', message: 'O agendador do servidor não está disponível.' }, { status: 503 });
      if (!antes.automacao.fluxos.some((f) => f.operacional)) return NextResponse.json({ error: 'incomplete', message: 'Conclua ao menos uma configuração antes de ativar.' }, { status: 409 });
    }
    await definirEstadoAutomacao(u.id, body.data.acao);
    if (body.data.acao === 'ativar') await executarAutomacao(u.id, 'manual');
    const estado = await estadoCompleto(u.id);
    return NextResponse.json(estado.automacao, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return NextResponse.json({ error: 'automation_failed', message: 'Não foi possível atualizar a automação agora.' }, { status: 500 });
  }
}

export async function POST() {
  const u = await usuario();
  if (u instanceof NextResponse) return u;
  try {
    const resultado = await executarAutomacao(u.id, 'manual');
    if (resultado === 'ocupada') return NextResponse.json({ error: 'already_running', message: 'A automação já está em execução.' }, { status: 409 });
    const estado = await estadoCompleto(u.id);
    return NextResponse.json(estado.automacao, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return NextResponse.json({ error: 'automation_failed', message: 'Não foi possível concluir a verificação.' }, { status: 500 });
  }
}
