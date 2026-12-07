import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getServerSupabase } from '@/lib/db/supabase';
import { medicoOuErro } from '@/lib/medico/acesso-servidor';
import { dataDocumento } from '@/lib/medico/documento-leitura';

const valor = z.number().positive().max(100_000_000);
const schema = z.object({
  entrada_id: z.string().uuid(), documento_id: z.string().uuid(),
  numero: z.string().trim().min(1).max(60),
  data: z.string().refine((s) => dataDocumento(s) === s),
  total: valor, liquido: valor.nullable(),
});

export async function POST(req: Request) {
  const u = await medicoOuErro();
  if (u instanceof NextResponse) return u;
  const body = schema.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ message: 'Confira os dados da nota fiscal.' }, { status: 400 });
  const entrada = body.data;
  const { data, error } = await getServerSupabase().rpc('confirmar_nota_recebida_medica', {
    p_user_id: u.id, p_entrada_id: entrada.entrada_id, p_documento_id: entrada.documento_id,
    p_numero: entrada.numero, p_emitida_em: entrada.data, p_total: entrada.total, p_liquido: entrada.liquido,
  });
  if (error || !data) return NextResponse.json({ message: 'A nota não foi vinculada. Confira o anexo, os valores e se já existe uma nota registrada.' }, { status: 409 });
  return NextResponse.json({ ok: true });
}
