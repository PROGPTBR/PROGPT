import { NextResponse } from 'next/server';

// Reconhece reentregas antigas sem ler o corpo nem registrar mensagens de grupos.
export async function POST() {
  return NextResponse.json({ ok: true, ignored: true });
}
