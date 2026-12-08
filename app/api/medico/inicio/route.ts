import { NextResponse } from 'next/server';
import { z } from 'zod';

import { medicoOuErro } from '@/lib/medico/acesso-servidor';
import { consultarDocumentosDoInicio } from '@/lib/medico/documentos-inicio';
import { avisoDocumentosPendentes, faltaNoInicio } from '@/lib/medico/inicio';
import { carregarEstado, salvarConfig } from '@/lib/medico/service';
import { ConfigSchema } from '@/lib/medico/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Formulário de início (sub-projeto 117).
//   PUT: salva um pedaço das respostas (a cada passo, para não perder nada).
const AcaoInicio = z.object({
  acao: z.enum(['avancar_documentos', 'concluir', 'pular']),
  confirmarDocumentosDepois: z.literal(true).optional(),
});

export async function GET() {
  const u = await medicoOuErro();
  if (u instanceof NextResponse) return u;
  try {
    return NextResponse.json(await consultarDocumentosDoInicio(u.id), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return NextResponse.json({ error: 'documents_unavailable', message: 'Não foi possível conferir os documentos. Tente novamente.' }, { status: 503 });
  }
}

export async function PUT(req: Request) {
  const u = await medicoOuErro();
  if (u instanceof NextResponse) return u;
  const body = ConfigSchema.partial().safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: 'invalid_body',
    message: body.error.flatten().fieldErrors.empresa_cnpj?.[0] ?? 'Confira os dados.' }, { status: 400 });
  if (!(await salvarConfig(u.id, body.data))) return NextResponse.json({ error: 'persist_failed', message: 'Não foi possível salvar agora.' }, { status: 500 });
  return NextResponse.json({ ok: true });
}

export async function POST(req: Request) {
  const u = await medicoOuErro();
  if (u instanceof NextResponse) return u;
  const body = AcaoInicio.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: 'invalid_body', message: 'Pedido inválido.' }, { status: 400 });
  const documentos = await consultarDocumentosDoInicio(u.id).catch(() => null);
  if (!documentos) return NextResponse.json({ error: 'documents_unavailable', message: 'Não foi possível conferir os documentos. Tente novamente.' }, { status: 503 });
  const pendentes = documentos.pendentes.length;
  if (pendentes && !body.data.confirmarDocumentosDepois) {
    return NextResponse.json({ error: 'documents_pending', message: avisoDocumentosPendentes(pendentes), pendentes }, { status: 409 });
  }
  if (body.data.acao === 'avancar_documentos') return NextResponse.json({ ok: true, ...documentos });
  if (body.data.acao === 'concluir') {
    const faltam = faltaNoInicio(await carregarEstado(u.id));
    if (faltam.length > 0) return NextResponse.json({ error: 'incompleto', message: 'Ainda falta responder alguma coisa.', faltam }, { status: 409 });
  }
  const ok = await salvarConfig(u.id, {
    inicio_status: body.data.acao === 'concluir' && !pendentes ? 'respondido' : 'pulado',
    inicio_em: new Date().toISOString(),
  });
  if (!ok) return NextResponse.json({ error: 'persist_failed', message: 'Não foi possível salvar agora.' }, { status: 500 });
  return NextResponse.json({ ok: true });
}
