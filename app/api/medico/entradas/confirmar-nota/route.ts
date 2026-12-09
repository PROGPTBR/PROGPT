import { NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { getServerSupabase } from '@/lib/db/supabase';
import { medicoOuErro } from '@/lib/medico/acesso-servidor';
import { dataDocumento } from '@/lib/medico/documento-leitura';
import { lerOriginalRecebido } from '@/lib/medico/documentos';
import { financeiraHabilitada } from '@/lib/medico/controles-financeiros';
import { medicoEhPiloto } from '@/lib/medico/pilotos';
import { agendadorDaAutomacaoDisponivel } from '@/lib/medico/automacao';

const valor = z.number().positive().max(100_000_000);
const schema = z.object({
  entrada_id: z.string().uuid(), documento_id: z.string().uuid(),
  numero: z.string().trim().min(1).max(60),
  data: z.string().refine((s) => dataDocumento(s) === s),
  total: valor, liquido: valor.nullable(),
  autorizar_envio: z.object({ conferido: z.literal(true), destinatario: z.string().trim().email().max(254) }).optional(),
});

export async function POST(req: Request) {
  const u = await medicoOuErro();
  if (u instanceof NextResponse) return u;
  const body = schema.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ message: 'Confira os dados da nota fiscal.' }, { status: 400 });
  const entrada = body.data;
  const db = getServerSupabase();
  if (entrada.autorizar_envio) {
    const agenda = await db.from('medico_automacao_config').select('estado').eq('user_id', u.id).maybeSingle();
    if (!medicoEhPiloto(u.id) || !agendadorDaAutomacaoDisponivel() || !financeiraHabilitada('envio_autorizado')
        || agenda.error || agenda.data?.estado !== 'ativa') {
      return NextResponse.json({ message: 'O envio após autorização não está disponível para esta conta.' }, { status: 409 });
    }
  }
  const original = await lerOriginalRecebido(u.id, entrada.documento_id).catch(() => null);
  if (!original) return NextResponse.json({ message: 'Não foi possível recuperar o anexo original.' }, { status: 409 });
  const { data, error } = await db.rpc('vincular_evidencia_nota_medica', {
    p_user_id: u.id, p_entrada: entrada.entrada_id, p_documento: entrada.documento_id,
    p_numero: entrada.numero, p_data: entrada.data, p_total: entrada.total, p_liquido: entrada.liquido,
    p_sha256: createHash('sha256').update(original.buf).digest('hex'),
    p_destinatario: entrada.autorizar_envio?.destinatario ?? null, p_fonte: null, p_fiscal: null,
  });
  if (error || !data) return NextResponse.json({ message: 'A nota não foi vinculada. Confira o anexo, os valores e se já existe uma nota registrada.' }, { status: 409 });
  return NextResponse.json({ ok: true, envio_autorizado: !!entrada.autorizar_envio });
}
