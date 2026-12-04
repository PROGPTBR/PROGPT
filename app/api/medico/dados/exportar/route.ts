import { NextResponse } from 'next/server';
import { Readable } from 'node:stream';

import { medicoOuErro } from '@/lib/medico/acesso-servidor';
import { criarPacoteDeDados } from '@/lib/medico/dados';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const user = await medicoOuErro();
  if (user instanceof NextResponse) return user;
  try {
    const arquivo = criarPacoteDeDados(user.id);
    const data = new Date().toISOString().slice(0, 10);
    const corpo = Readable.toWeb(arquivo, {
      strategy: { highWaterMark: 64 * 1024, size: (chunk: Uint8Array) => chunk.byteLength },
    }) as ReadableStream<Uint8Array>;
    return new NextResponse(corpo, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="area-medica-${data}.zip"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    console.error(
      '[medico/dados/exportar]',
      error instanceof Error ? error.message : 'erro_desconhecido',
    );
    return NextResponse.json(
      {
        error: 'export_failed',
        message: 'Não foi possível preparar a exportação agora.',
      },
      { status: 500 },
    );
  }
}
