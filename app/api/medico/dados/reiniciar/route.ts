import { NextResponse } from 'next/server';
import { z } from 'zod';

import { medicoOuErro } from '@/lib/medico/acesso-servidor';
import { reiniciarDados } from '@/lib/medico/dados';
import { recordAuditLog } from '@/lib/observability/audit-log';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Confirmacao = z.object({
  operacao_id: z.string().uuid(),
  confirmacao: z.literal('REINICIAR'),
  ciente: z.literal(true),
});

export async function POST(request: Request) {
  const user = await medicoOuErro();
  if (user instanceof NextResponse) return user;
  const body = Confirmacao.safeParse(await request.json().catch(() => null));
  if (!body.success)
    return NextResponse.json(
      { error: 'invalid_confirmation', message: 'Confirmação inválida.' },
      { status: 400 },
    );

  try {
    const resultado = await reiniciarDados(user.id, body.data.operacao_id);
    await recordAuditLog({
      actorId: user.id,
      actorEmail: user.email ?? null,
      action: 'area_medica.data_reset',
      resourceType: 'medico_reinicializacao',
      resourceId: resultado.operacao_id,
      metadata: { resultado: 'sucesso', contagens: resultado.contagens },
    });
    return NextResponse.json(resultado, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    const mensagem = error instanceof Error ? error.message : 'erro_desconhecido';
    const ocupado = mensagem === 'reinicializacao_em_andamento';
    console.error('[medico/dados/reiniciar]', ocupado ? mensagem : 'falha_na_operacao');
    await recordAuditLog({
      actorId: user.id,
      actorEmail: user.email ?? null,
      action: 'area_medica.data_reset',
      resourceType: 'medico_reinicializacao',
      resourceId: body.data.operacao_id,
      metadata: {
        resultado: 'erro',
        codigo: ocupado ? 'em_andamento' : 'falha',
      },
    });
    return NextResponse.json(
      {
        error: ocupado ? 'reset_in_progress' : 'reset_failed',
        message: ocupado
          ? 'Já existe uma reinicialização em andamento.'
          : 'Não foi possível concluir a reinicialização. Seus dados não serão indicados como reiniciados.',
      },
      { status: ocupado ? 409 : 500 },
    );
  }
}
