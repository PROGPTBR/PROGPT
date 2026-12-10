import { NextResponse } from 'next/server';
import { z } from 'zod';

import { getServerSupabase } from '@/lib/db/supabase';
import { medicoOuErro } from '@/lib/medico/acesso-servidor';
import { hashExtrato, lerExtratoPersistente } from '@/lib/medico/extrato-importacao';
import { dataDocumento } from '@/lib/medico/documento-leitura';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const uuid = z.string().uuid();
const alocacao = z.object({
  movimento_id: uuid,
  partes: z.array(z.object({ demonstrativo_id: uuid, valor: z.number().positive().lt(10 ** 12) })).min(1).max(50),
});
const estorno = z.object({ movimento_id: uuid, estorno_id: uuid });
const erro = (message: string, status = 400) => NextResponse.json({ message }, { status });
const dia = z.string().refine((s) => dataDocumento(s) === s);
const motivo = z.string().trim().min(3).max(500);
const dadosPagamento = {
  requisicao: uuid, hospital_id: uuid, nota_id: uuid, data: dia,
  valor: z.number().positive().lt(10 ** 12), observacao: z.string().trim().max(500).default(''), confirmar_distinto: z.boolean().default(false),
};
const pagamento = z.discriminatedUnion('acao', [
  z.object({ acao: z.literal('registrar_pagamento'), ...dadosPagamento }).strict(),
  z.object({ acao: z.literal('corrigir_pagamento'), ...dadosPagamento, anterior: uuid, motivo }).strict(),
  z.object({ acao: z.literal('estornar_pagamento'), anterior: uuid, motivo }).strict(),
]);

export async function GET(req: Request) {
  const u = await medicoOuErro();
  if (u instanceof NextResponse) return u;
  const db = getServerSupabase();
  const movimento = new URL(req.url).searchParams.get('movimento');
  if (movimento !== null) {
    if (!uuid.safeParse(movimento).success) return erro('Movimento inválido.');
    const { data, error } = await db.from('medico_alocacoes')
      .select('id, demonstrativo_id, valor, criado_em, estornado_em')
      .eq('user_id', u.id).eq('movimento_id', movimento).order('criado_em');
    return error ? erro('Não foi possível consultar o histórico.', 500) : NextResponse.json(data);
  }
  const [historico, cobertura] = await Promise.all([
    db.from('medico_extratos_importados').select('id, origem, ultimo_dia, novos, total, criado_em, cobertura_inicio, cobertura_fim, cobertura_confirmada_em, versao, versao_cobertura')
      .eq('user_id', u.id).order('versao', { ascending: false }).limit(20),
    db.from('medico_extratos_importados').select('ultimo_dia').eq('user_id', u.id)
      .order('ultimo_dia', { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (historico.error || cobertura.error) return erro('Não foi possível consultar as importações.', 500);
  return NextResponse.json({ historico: historico.data, ultimoDia: cobertura.data?.ultimo_dia ?? null });
}

const cobertura = z.object({ importacao: uuid, inicio: dia, fim: dia, conferida: z.literal(true) });
const conferenciaExtrato = z.array(z.object({
  chave: z.string().min(1).max(500), pagamento_id: uuid.nullable(), distinto: z.boolean(), candidatos: z.array(uuid).min(1),
})).max(500);

export async function PATCH(req: Request) {
  const u = await medicoOuErro();
  if (u instanceof NextResponse) return u;
  const entrada = cobertura.safeParse(await req.json().catch(() => null));
  if (!entrada.success) return erro('Informe o período conferido no extrato.');
  const { importacao, inicio, fim } = entrada.data;
  if (inicio > fim) return erro('O período declarado é inválido.');
  const r = await getServerSupabase().rpc('confirmar_cobertura_bancaria_medica', {
    p_user_id: u.id, p_importacao: importacao, p_inicio: inicio, p_fim: fim, p_periodo_conferido: entrada.data.conferida,
  });
  if (r.error || !r.data) return erro('Confira o período e selecione a importação mais recente.', 409);
  return NextResponse.json({ ok: true });
}

export async function POST(req: Request) {
  const u = await medicoOuErro();
  if (u instanceof NextResponse) return u;
  const db = getServerSupabase();
  const tipo = req.headers.get('content-type') ?? '';
  if (tipo.startsWith('multipart/form-data')) {
    if (Number(req.headers.get('content-length')) > 2_200_000) return erro('O extrato ultrapassa 2 MB.', 413);
    const form = await req.formData().catch(() => null);
    const arquivo = form?.get('arquivo');
    if (!(arquivo instanceof File) || arquivo.size < 1 || arquivo.size > 2_000_000) return erro('Selecione um extrato de até 2 MB.');
    const origem = arquivo.name.toLowerCase().split('.').at(-1);
    if (origem !== 'ofx' && origem !== 'csv') return erro('Selecione um arquivo OFX ou CSV.');
    const bytes = new Uint8Array(await arquivo.arrayBuffer());
    let linhas: ReturnType<typeof lerExtratoPersistente>;
    let decisoes: z.infer<typeof conferenciaExtrato>;
    try {
      const utf8 = new TextDecoder().decode(bytes);
      const texto = origem === 'ofx' && utf8.includes('\uFFFD') ? new TextDecoder('windows-1252').decode(bytes) : utf8;
      linhas = lerExtratoPersistente(texto, origem);
      decisoes = conferenciaExtrato.parse(JSON.parse(String(form?.get('conferencia') ?? '[]')));
    } catch (e) {
      return erro(e instanceof Error ? e.message : 'Extrato inválido.');
    }
    const r = await db.rpc('importar_extrato_medico', { p_user_id: u.id, p_hash: hashExtrato(bytes), p_origem: origem, p_linhas: linhas, p_conferencia: decisoes });
    if (r.error?.message === 'possivel_duplicidade_entre_fontes') {
      return erro('Há um possível lançamento repetido em outro formato ou canal. Confira a origem antes de importar.', 409);
    }
    if (r.error?.message === 'possivel_duplicidade_pagamento_manual') {
      return NextResponse.json({ conferencia: JSON.parse(r.error.details || '[]') });
    }
    if (r.error?.message === 'extrato_data_futura') return erro('Há lançamentos com data futura.');
    return r.error ? erro('Não foi possível registrar o extrato.', 409) : NextResponse.json({ novos: r.data });
  }

  const corpo = await req.json().catch(() => null);
  if (corpo && typeof corpo === 'object' && 'acao' in corpo) {
    const entrada = pagamento.safeParse(corpo);
    if (!entrada.success) return erro('Confira a nota, o valor, a data e o motivo da correção ou do estorno.');
    const p = entrada.data;
    const acaoComValor = p.acao !== 'estornar_pagamento';
    const r = await db.rpc('registrar_pagamento_manual_medico', {
      p_user_id: u.id, p_requisicao: acaoComValor ? p.requisicao : null, p_hospital: acaoComValor ? p.hospital_id : null,
      p_nota: acaoComValor ? p.nota_id : null, p_data: acaoComValor ? p.data : null, p_valor: acaoComValor ? p.valor : null,
      p_observacao: acaoComValor ? p.observacao : null, p_anterior: p.acao === 'registrar_pagamento' ? null : p.anterior,
      p_motivo: p.acao === 'registrar_pagamento' ? null : p.motivo,
      p_confirmar_distinto: acaoComValor && p.confirmar_distinto,
    });
    if (r.error?.message === 'possivel_duplicidade_pagamento_manual') {
      return NextResponse.json({ code: 'conferir_pagamento', message: 'Há um crédito com a mesma data e valor. Confira os movimentos antes de registrar um pagamento distinto.' }, { status: 409 });
    }
    if (r.error || !r.data) return erro('O pagamento não foi atualizado. Confira a nota, o saldo e o histórico.', 409);
    return NextResponse.json({ ok: true, id: r.data });
  }
  const entrada = z.union([estorno, alocacao]).safeParse(corpo);
  if (!entrada.success) return erro('Confira os valores e as notas selecionadas.');
  const dados = entrada.data;
  const { data, error } = await db.rpc('conciliar_movimento_medico', {
    p_user_id: u.id, p_movimento_id: dados.movimento_id,
    p_partes: 'partes' in dados ? dados.partes : [],
    p_estorno: 'estorno_id' in dados ? dados.estorno_id : null,
  });
  if (error || !data) return erro('A ação não foi aplicada. Confira o saldo, o histórico e a disponibilidade do movimento.', 409);
  return NextResponse.json({ ok: true });
}
