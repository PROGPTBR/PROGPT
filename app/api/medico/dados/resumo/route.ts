import { NextResponse } from 'next/server';

import { medicoOuErro } from '@/lib/medico/acesso-servidor';
import { resumoDosDados } from '@/lib/medico/dados';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const user = await medicoOuErro();
  if (user instanceof NextResponse) return user;
  try {
    return NextResponse.json(await resumoDosDados(user.id), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    console.error(
      '[medico/dados/resumo]',
      error instanceof Error ? error.message : 'erro_desconhecido',
    );
    return NextResponse.json(
      { error: 'summary_failed', message: 'Não foi possível consultar os dados agora.' },
      { status: 500 },
    );
  }
}
