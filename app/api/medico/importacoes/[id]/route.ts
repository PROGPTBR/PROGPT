import { NextResponse } from 'next/server';

import { medicoOuErro } from '@/lib/medico/acesso-servidor';
import { confirmarImportacao } from '@/lib/medico/importacoes';
import { RegraMedica } from '@/lib/medico/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(_req: Request, { params }: { params: { id: string } }) {
  const usuario = await medicoOuErro();
  if (usuario instanceof NextResponse) return usuario;
  if (!/^[0-9a-f-]{36}$/i.test(params.id)) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  try {
    return NextResponse.json(await confirmarImportacao(usuario.id, params.id));
  } catch (error) {
    if (error instanceof RegraMedica) return NextResponse.json({ error: 'needs_review', message: error.message }, { status: 409 });
    console.error('[medico/importacoes/confirmar] falha ao confirmar upload');
    return NextResponse.json({ error: 'persist_failed', message: 'Não foi possível confirmar a importação agora.' }, { status: 500 });
  }
}
