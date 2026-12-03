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
      if (!antes.automacao.agendador_disponivel) return NextResponse.json({ error: 'scheduler_unavailable', message: 'As verificações automáticas estão desligadas no servidor. A 2B Supply já foi avisada.' }, { status: 503 });
      if (!antes.automacao.fluxos.some((f) => f.operacional)) return NextResponse.json({ error: 'incomplete', message: 'Antes de ativar, conclua pelo menos um passo do passo a passo (por exemplo, cadastrar um hospital).' }, { status: 409 });
    }
    await definirEstadoAutomacao(u.id, body.data.acao);
    // Se a primeira verificação falhar, a automação continua ativa e a falha
    // aparece explicada no painel; não é motivo para devolver erro.
    if (body.data.acao === 'ativar') await executarAutomacao(u.id, 'manual').catch((e) => console.error('[medico/automacao] primeira verificação:', e instanceof Error ? e.message : e));
    const estado = await estadoCompleto(u.id);
    return NextResponse.json(estado.automacao, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return NextResponse.json({ error: 'automation_failed', message: 'Não deu para mudar a automação agora. Tente de novo em instantes.' }, { status: 500 });
  }
}

export async function POST() {
  const u = await usuario();
  if (u instanceof NextResponse) return u;
  try {
    const resultado = await executarAutomacao(u.id, 'manual').catch((e) => {
      // A falha fica registrada e explicada no painel; a resposta traz o estado.
      console.error('[medico/automacao] verificação manual:', e instanceof Error ? e.message : e);
      return 'falhou' as const;
    });
    if (resultado === 'ocupada') return NextResponse.json({ error: 'already_running', message: 'Uma verificação já está em andamento. Espere um minuto e veja o resultado aqui.' }, { status: 409 });
    const estado = await estadoCompleto(u.id);
    return NextResponse.json(estado.automacao, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return NextResponse.json({ error: 'automation_failed', message: 'Não deu para abrir as verificações agora. Tente de novo em instantes.' }, { status: 500 });
  }
}
