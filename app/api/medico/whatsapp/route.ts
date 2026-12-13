import { NextResponse } from 'next/server';
import { medicoOuErro } from '@/lib/medico/acesso-servidor';

export const dynamic = 'force-dynamic';

export async function GET() {
  const u = await medicoOuErro();
  if (u instanceof NextResponse) return u;
  return NextResponse.json({ estado: 'close', grupos: [], configurado: false }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST() {
  const u = await medicoOuErro();
  if (u instanceof NextResponse) return u;
  return NextResponse.json({ error: 'sem_whatsapp', message: 'O WhatsApp institucional ainda está indisponível.' }, { status: 503 });
}
