import { NextResponse } from 'next/server';

import { medicoOuErro } from '@/lib/medico/acesso-servidor';
import { criarPreviaImportacao, type TipoImportacao } from '@/lib/medico/importacoes';
import { RegraMedica } from '@/lib/medico/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const usuario = await medicoOuErro();
  if (usuario instanceof NextResponse) return usuario;
  const form = await req.formData().catch(() => null);
  const arquivo = form?.get('arquivo');
  const tipo = String(form?.get('tipo') ?? '') as TipoImportacao;
  const hospitalId = String(form?.get('hospital_id') ?? '');
  const competencia = String(form?.get('competencia') ?? '').trim();
  const observacoes = String(form?.get('observacoes') ?? '').trim();
  if (!form || !(arquivo instanceof File) || !['cirurgias', 'demonstrativo'].includes(tipo)) {
    return NextResponse.json({ error: 'invalid_body', message: 'Escolha o tipo e o arquivo da importação.' }, { status: 400 });
  }
  try {
    const previa = await criarPreviaImportacao(
      usuario.id,
      { nome: arquivo.name || 'arquivo', mime: arquivo.type, buf: Buffer.from(await arquivo.arrayBuffer()) },
      { tipo, hospital_id: hospitalId, competencia, observacoes },
    );
    return NextResponse.json({ previa });
  } catch (error) {
    if (error instanceof RegraMedica) return NextResponse.json({ error: 'invalid_body', message: error.message }, { status: 400 });
    console.error('[medico/importacoes] falha ao preparar upload');
    return NextResponse.json({ error: 'persist_failed', message: 'Não foi possível preparar a importação agora.' }, { status: 500 });
  }
}
