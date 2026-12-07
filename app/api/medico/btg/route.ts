import { NextResponse } from 'next/server';
import { medicoOuErro } from '@/lib/medico/acesso-servidor';
import { desconectarBanco } from '@/lib/medico/btg';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// DELETE /api/medico/btg: desliga a conta (os movimentos já gravados ficam).
export async function DELETE() {
  const u = await medicoOuErro();
  if (u instanceof NextResponse) return u;
  await desconectarBanco(u.id);
  return NextResponse.json({ ok: true });
}
