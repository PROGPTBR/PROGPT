import { NextResponse } from 'next/server';
import { z } from 'zod';

import { checkChatRateLimit } from '@/lib/rate-limit';
import { medicoOuErro } from '@/lib/medico/acesso-servidor';
import { extrairCirurgias, extrairDemonstrativo } from '@/lib/medico/extrair';
import { hojeEmBrasilia } from '@/lib/vitrine/datas';
import { classificarDocumento } from '@/lib/medico/documento-leitura';
import { lerDocumentoTabular } from '@/lib/medico/documento-xlsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.object({
  tipo: z.enum(['cirurgias', 'demonstrativo']),
  texto: z.string().trim().min(10).max(400_000),
  hospitais: z.array(z.string().max(120)).max(50).default([]),
});

// POST /api/medico/extrair: a IA lê a lista de cirurgias (WhatsApp, anotações)
// ou o demonstrativo do hospital. Só devolve a leitura; quem grava é o médico,
// depois de conferir.
export async function POST(req: Request) {
  const u = await medicoOuErro();
  if (u instanceof NextResponse) return u;

  const limite = await checkChatRateLimit();
  if (!limite.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', message: 'Muitas leituras em pouco tempo. Aguarde um minuto e tente de novo.' },
      { status: 429 },
    );
  }

  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: 'invalid_body', message: 'Cole o texto ou importe o arquivo antes de pedir a leitura.' }, { status: 400 });
  }

  try {
    const hoje = hojeEmBrasilia();
    const { tipo, texto, hospitais } = body.data;
    const tabela = lerDocumentoTabular(texto);
    const classificacao = tabela?.tipo ?? classificarDocumento(texto);
    const erroLeitura = (message: string) => NextResponse.json({ error: 'conferencia_necessaria', message }, { status: 422 });
    if (
      (tipo === 'demonstrativo' && ['cirurgias', 'nota', 'comprovante'].includes(classificacao)) ||
      (tipo === 'cirurgias' && ['autorizacao', 'complementar', 'nota', 'comprovante'].includes(classificacao))
    ) return erroLeitura('Este documento pertence a outro fluxo da Área Médica. Confira o tipo antes de registrar.');
    if (/planilha vazia ou sem células legíveis|linha\(s\) adicional\(is\) omitida\(s\)/i.test(texto)) {
      return erroLeitura('A importação não contém todas as linhas legíveis. Confira o arquivo original.');
    }
    if (tabela && classificacao !== 'desconhecido') {
      if (tabela.motivo) return erroLeitura(tabela.motivo);
      if (tipo === 'cirurgias') return NextResponse.json({ leitura: { cirurgias: tabela.linhas.map((l) => ({ ...l, valor: l.previsto })) } });
      if (tabela.linhas.some((l) => l.autorizado === null)) return erroLeitura('Confira o valor autorizado de cada procedimento.');
      const nomes = [...new Set(tabela.linhas.map((l) => l.hospital).filter(Boolean))];
      const referencias = [...new Set(tabela.linhas.map((l) => l.competencia).filter(Boolean))];
      if (nomes.length > 1 || referencias.length > 1) return erroLeitura('Separe o demonstrativo por hospital e competência.');
      const itens = tabela.linhas.map((l) => ({ ...l, valor: l.autorizado }));
      return NextResponse.json({ leitura: { hospital: nomes[0] ?? null, referencia: referencias[0] ?? null, valor_total: null, itens } });
    }
    if (tipo === 'demonstrativo' && !/\b(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{4})\b/.test(texto)) {
      return erroLeitura('Não há linhas datadas para conferir. Quantidades e totais não identificam procedimentos.');
    }
    const leitura =
      tipo === 'cirurgias' ? await extrairCirurgias(texto, hoje, hospitais, u.id) : await extrairDemonstrativo(texto, hoje, u.id);
    if (tipo === 'demonstrativo' && 'itens' in leitura && leitura.itens.length === 0) {
      return erroLeitura('Não foram identificados procedimentos completos no documento. Confira o arquivo original.');
    }
    return NextResponse.json({ leitura });
  } catch (err) {
    console.error('[medico] leitura por IA falhou:', err instanceof Error ? err.message : err);
    return NextResponse.json(
      { error: 'falhou', message: 'Não foi possível ler o texto agora. Tente de novo em instantes.' },
      { status: 500 },
    );
  }
}
