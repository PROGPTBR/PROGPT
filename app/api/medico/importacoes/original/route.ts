import { NextResponse } from 'next/server';
import { z } from 'zod';

import { medicoOuErro } from '@/lib/medico/acesso-servidor';
import { prepararOriginalGuardado } from '@/lib/medico/importacoes';
import { RegraMedica } from '@/lib/medico/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z.object({
  documentoId: z.string().uuid(),
  hospitalId: z.string().uuid().or(z.literal('')).optional(),
  competencia: z.string().trim().max(120).optional(),
});

export async function POST(req: Request) {
  const usuario = await medicoOuErro();
  if (usuario instanceof NextResponse) return usuario;
  const corpo = schema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return NextResponse.json({ message: 'Confira o documento, hospital e competência.' }, { status: 400 });
  try {
    const { documentoId, hospitalId, competencia } = corpo.data;
    return NextResponse.json(await prepararOriginalGuardado(usuario.id, documentoId, hospitalId, competencia));
  } catch (error) {
    if (error instanceof RegraMedica) return NextResponse.json({ message: error.message }, { status: 409 });
    console.error('[medico/importacoes/original] falha ao preparar original');
    return NextResponse.json({ message: 'Não foi possível ler o arquivo guardado agora. Tente reprocessar.' }, { status: 500 });
  }
}
