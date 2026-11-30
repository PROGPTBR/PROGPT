import { NextResponse } from 'next/server';

import { getServerSupabase } from '@/lib/db/supabase';
import { medicoOuErro } from '@/lib/medico/acesso-servidor';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// POST /api/medico/tour: o médico concluiu ou pulou o tour (sub-projeto 120).
// Fica no cadastro dele, não no navegador: primeiro acesso é da pessoa.
export async function POST() {
  const u = await medicoOuErro();
  if (u instanceof NextResponse) return u;
  const { error } = await getServerSupabase().from('medico_config').upsert({ user_id: u.id, tour_visto_em: new Date().toISOString() });
  if (error) return NextResponse.json({ error: 'persist_failed' }, { status: 500 });
  return new NextResponse(null, { status: 204 });
}
