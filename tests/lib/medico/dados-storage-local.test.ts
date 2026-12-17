import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createClient } from '@supabase/supabase-js';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  limparBackupsExpirados,
  recuperarPacoteDeDados,
  reiniciarDados,
  criarPacoteDeDados,
} from '@/lib/medico/dados';
import { BACKUPS_BUCKET, LIMITE_PARTE } from '@/lib/medico/backup-segmentado';
import { retomarOriginalRecebido, limparOriginaisInterrompidos, linkDoDocumento, guardarDocumento } from '@/lib/medico/documentos';
import { consultarDocumentosDoInicio } from '@/lib/medico/documentos-inicio';
import { processarDocumentoSobDemanda, processarDocumentosRecebidos } from '@/lib/medico/processar-documentos';
import { executarAutomacao, executarAutomacoesAgendadas } from '@/lib/medico/automacao';
import { confirmarImportacao, criarPreviaImportacao, prepararOriginalGuardado } from '@/lib/medico/importacoes';
import { linhasDaConciliacao } from '@/lib/medico/conciliacao-visao';
import { apagar, atualizarCirurgia, carregarEstado, criarCirurgias, criarDemonstrativo, historicoDaCirurgia, marcarEntradasTratadas } from '@/lib/medico/service';
import { enviarPelaFila, executarPedidosDeNota } from '@/lib/medico/outbox';
import { CirurgiaSchema } from '@/lib/medico/types';
import { encaminharNota, enviarCobrancaHospitalManual, executarFluxoEmail } from '@/lib/medico/faturamento-automatico';
import { hashExtrato, lerExtratoPersistente } from '@/lib/medico/extrato-importacao';
import { origemLiberadaParaContador } from '@/lib/medico/nota-contador';
import { hojeEmBrasilia } from '@/lib/vitrine/datas';
import { gerarPdfDeTexto } from '../../fixtures/medico/pdf-texto';
import { CNPJ_ALFANUMERICO_SINTETICO, CNPJ_INVALIDO_SINTETICO, CNPJ_NUMERICO_SINTETICO } from '../../fixtures/medico/cnpj-sintetico';
import { CHAVE_NFSE_SINTETICA, extratoSintetico, PDF_NFSE_SINTETICO, XML_NFSE_INVALIDO, XML_NFSE_SINTETICO } from '../../fixtures/medico/faturamento-sintetico';

const estado = vi.hoisted(() => ({
  chave: process.env.MEDICO_TEST_LOCAL_SERVICE_ROLE,
  falharSegundaParte: false,
  falharLimpeza: false,
  antesDeAceitarSmtp: undefined as (() => Promise<void>) | undefined,
  emails: [] as { messageId: string; to: string; subject: string; text: string; attachments?: { content: Buffer }[] }[],
}));
vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail: async (mensagem: (typeof estado.emails)[number]) => {
  await estado.antesDeAceitarSmtp?.();
  estado.emails.push(mensagem);
  return { messageId: mensagem.messageId };
} }) } }));
vi.mock('@/lib/db/supabase', () => ({ getServerSupabase: () => ({
  rpc: db.rpc.bind(db), storage: db.storage, auth: db.auth,
  from(tabela: string) {
    if (['profiles_with_email','profiles'].includes(tabela)) return { select: () => ({ eq: () => ({
      maybeSingle: async () => ({ data: { email: 'medico@example.test', super_admin: false, area_medica: 'medico' } }),
    }) }) };
    return db.from(tabela);
  },
}) }));
// Suite opt-in. Endereço fixo para impedir execução contra produção.
const db = createClient('http://127.0.0.1:54321', estado.chave || 'ignorado', {
  auth: { persistSession: false, autoRefreshToken: false },
  global: {
    fetch(input, init) {
      const url = String(input);
      if (
        estado.falharSegundaParte &&
        init?.method === 'POST' &&
        /medico-backups\/.*-parte-2\.bin$/.test(url)
      )
        return Promise.resolve(
          Response.json({ message: 'falha sintética de upload' }, { status: 400 }),
        );
      if (
        estado.falharLimpeza &&
        init?.method === 'DELETE' &&
        url.endsWith('/object/medico-documentos')
      )
        return Promise.resolve(
          Response.json({ message: 'falha sintética de limpeza' }, { status: 400 }),
        );
      return fetch(input, init);
    },
  },
});

function semErro(resultado: { error: unknown }) {
  if (resultado.error) throw resultado.error;
}

async function simularNotaAceita(medico: string, nota: string, enviada: string) {
  const original = ok(await db.from('medico_documentos').insert({
    user_id: medico, demonstrativo_id: nota, tipo: 'nota', nome: 'nota-ficticia.pdf',
    caminho: `${medico}/inbound/${randomUUID()}`, mime: 'application/pdf',
  }).select('id').single());
  semErro(await db.from('medico_nota_evidencias').insert({
    user_id: medico, demonstrativo_id: nota, documento_id: original.id, modo: 'manual', sha256: '0'.repeat(64),
  }));
  semErro(await db.from('medico_outbox').insert({
    user_id: medico, demonstrativo_id: nota, acao: 'envio_nota', status: 'enviado', enviado_em: `${enviada}T15:00:00Z`,
  }));
}

function confirmarVencimento(medico: string, nota: string, inicio: string, vencimento: string) {
  return db.rpc('confirmar_condicao_hospitalar_medica', {
    p_user_id: medico, p_id: nota, p_confirmacao: {
      tipo: 'pagamento', marco: 'envio', data_marco: inicio, vencimento, fonte: 'Contrato fictício de homologação',
    },
  });
}

function ok<T>(resultado: { data: T; error: unknown }): NonNullable<T> {
  semErro(resultado);
  if (resultado.data === null || resultado.data === undefined)
    throw new Error('resposta local vazia');
  return resultado.data;
}

async function novoMedico() {
  const resultado = await db.auth.admin.createUser({
    email: `teste-${randomUUID()}@example.test`,
    email_confirm: true,
  });
  if (resultado.error) throw resultado.error;
  return resultado.data.user.id;
}

async function documento(userId: string, bytes: Buffer, inbound = false) {
  const id = randomUUID();
  const caminho = `${userId}/${inbound ? 'inbound/' : ''}${id}.pdf`;
  ok(
    await db.storage
      .from('medico-documentos')
      .upload(caminho, bytes, { contentType: 'application/pdf' }),
  );
  semErro(
    await db.from('medico_documentos').insert({
      id,
      user_id: userId,
      nome: 'teste.pdf',
      caminho,
      tipo: 'nota',
      tamanho: bytes.length,
    }),
  );
  return { id, caminho };
}

async function objetos(userId: string, op: string) {
  return ok(await db.storage.from(BACKUPS_BUCKET).list(`${userId}/${op}`));
}

async function expirar(userId: string, op: string) {
  semErro(
    await db
      .from('medico_reinicializacoes')
      .update({ backup_expira_em: new Date(0).toISOString() })
      .eq('id', op)
      .eq('user_id', userId),
  );
  await limparBackupsExpirados();
  expect(await objetos(userId, op)).toHaveLength(0);
}

describe.skipIf(!estado.chave)('reset e Storage em Supabase local', () => {
  beforeEach(() => {
    estado.falharSegundaParte = false;
    estado.falharLimpeza = false;
    estado.antesDeAceitarSmtp = undefined;
    estado.emails.length = 0;
  });

  it('edita o mesmo cadastro, preserva a autorização e bloqueia acesso e revisão concorrentes', async () => {
    const [medico, outro] = await Promise.all([novoMedico(), novoMedico()]);
    try {
      const hospital = ok(await db.from('medico_hospitais').insert({ user_id: medico, nome: 'Hospital Sintético' }).select('id').single()).id;
      const hoje = hojeEmBrasilia();
      const [cirurgia] = await criarCirurgias(medico, [CirurgiaSchema.parse({
        hospital_id: hospital, paciente: 'Paciente Fictícia Souza', procedimento: 'Cirurgia sintética',
        data: hoje, valor: 150, competencia: hoje.slice(5, 7) + '/' + hoje.slice(0, 4),
      })]);
      const id = cirurgia!.id;
      expect(cirurgia!.competencia).toBe(hoje.slice(0, 7));
      await criarDemonstrativo(medico, {
        hospital_id: hospital, recebido_em: hoje, referencia: hoje.slice(0, 7), valor_total: 200, criar_faltantes: false,
        itens: [{ data: hoje, paciente: cirurgia!.paciente, procedimento: cirurgia!.procedimento, convenio: '', valor: 200 }],
      });
      const antes = await carregarEstado(medico);
      const cadastro = antes.cirurgias.find((c) => c.id === id)!;
      expect(cadastro.demonstrativo_id).toBeTruthy();
      const patch = { acao: 'editar_cadastro', revisao_cadastro: cadastro.revisao_cadastro } as const;
      await expect(atualizarCirurgia(outro, id, { ...patch, valor: 99 })).rejects.toThrow('não encontrada');
      await expect(historicoDaCirurgia(outro, id)).resolves.toBeNull();
      await expect(atualizarCirurgia(medico, id, { ...patch, paciente: 'Outra Pessoa Fictícia' })).rejects.toThrow('exigem conferência');
      const concorrentes = await Promise.allSettled([
        atualizarCirurgia(medico, id, { ...patch, valor: 160 }),
        atualizarCirurgia(medico, id, { ...patch, valor: 170 }),
      ]);
      expect(concorrentes.filter((r) => r.status === 'fulfilled')).toEqual([{ status: 'fulfilled', value: true }]);
      const depois = await carregarEstado(medico);
      const atualizado = depois.cirurgias.find((c) => c.id === id)!;
      expect(atualizado).toMatchObject({ id, origem: cadastro.origem, demonstrativo_id: cadastro.demonstrativo_id, previsto_base_divergencia: 150 });
      expect([160, 170]).toContain(atualizado.valor);
      expect(depois.demonstrativos).toEqual(antes.demonstrativos);
      expect(await historicoDaCirurgia(medico, id)).toMatchObject([{ antes: { valor: 150 }, depois: { valor: atualizado.valor }, origem: 'edicao' }]);
      expect(estado.emails).toHaveLength(0);
    } finally {
      semErro(await db.auth.admin.deleteUser(medico));
      semErro(await db.auth.admin.deleteUser(outro));
    }
  });

  it('reativa o mesmo agendamento e desfaz apenas uma confirmação manual sem vínculos', async () => {
    const medico = await novoMedico();
    try {
      const hospital = ok(await db.from('medico_hospitais').insert({ user_id: medico, nome: 'Hospital Roteiro de Agenda' }).select('id').single()).id;
      const hoje = hojeEmBrasilia();
      const [cirurgia] = await criarCirurgias(medico, [CirurgiaSchema.parse({
        hospital_id: hospital, paciente: 'Paciente Agenda Reativação', procedimento: 'Procedimento fictício', data: hoje, confirmar: true,
      })]);
      const id = cirurgia!.id;
      const estadoDaCirurgia = async () => (await carregarEstado(medico)).cirurgias.find((c) => c.id === id);
      await atualizarCirurgia(medico, id, { acao: 'cancelar', revisao_agenda: 0 });
      await expect(atualizarCirurgia(medico, id, { acao: 'confirmar', revisao_agenda: 1 })).rejects.toThrow();
      await atualizarCirurgia(medico, id, { acao: 'reativar', revisao_agenda: 1 });
      expect(await estadoDaCirurgia()).toMatchObject({ id, confirmar: true, cancelada_em: null, revisao_agenda: 2 });
      await atualizarCirurgia(medico, id, { acao: 'confirmar', revisao_agenda: 2 });
      await atualizarCirurgia(medico, id, { acao: 'desfazer_confirmacao', revisao_agenda: 3 });
      expect(await estadoDaCirurgia()).toMatchObject({ confirmar: true, confirmada_na_agenda: false, revisao_agenda: 4 });
      await atualizarCirurgia(medico, id, { acao: 'confirmar', revisao_agenda: 4 });
      await criarDemonstrativo(medico, {
        hospital_id: hospital, recebido_em: hoje, referencia: hoje.slice(0, 7), valor_total: 100, criar_faltantes: false,
        itens: [{ data: hoje, paciente: cirurgia!.paciente, procedimento: cirurgia!.procedimento, convenio: '', valor: 100 }],
      });
      await expect(atualizarCirurgia(medico, id, { acao: 'desfazer_confirmacao', revisao_agenda: 5 })).rejects.toThrow('vínculos');
      const [ficticia] = await criarCirurgias(medico, [CirurgiaSchema.parse({
        hospital_id: hospital, paciente: 'Paciente Fictício Sem Vínculo', procedimento: 'Simulação', data: hoje, confirmar: true,
      })]);
      await atualizarCirurgia(medico, ficticia!.id, { acao: 'confirmar', revisao_agenda: 0 });
      await atualizarCirurgia(medico, ficticia!.id, { acao: 'desfazer_confirmacao', revisao_agenda: 1 });
      await expect(apagar(medico, 'cirurgias', ficticia!.id, 2)).resolves.toBe(true);
    } finally {
      semErro(await db.auth.admin.deleteUser(medico));
    }
  });

  it('vincula a cobertura à última versão e usa o relógio SQL com o Node adiantado ou atrasado', async () => {
    const medico = await novoMedico();
    const horaReal = Date.now();
    const dia = (offset: number) => hojeEmBrasilia(new Date(horaReal + offset * 86_400_000));
    try {
      const hospital = ok(await db.from('medico_hospitais').insert({
        user_id: medico, nome: 'Hospital Tempo', email_cobrancas: 'hospital@example.test', cobrar_auto: true,
      }).select('id').single()).id;
      const nota = ok(await db.from('medico_demonstrativos').insert({
        user_id: medico, hospital_id: hospital, valor_total: 100, tipo: 'hospital',
        nota_numero: 'T-100', nota_emitida_em: dia(-8), nota_enviada_em: dia(-7), vencimento_em: dia(-3), recebido_em: dia(-8),
      }).select('id').single()).id;
      await simularNotaAceita(medico, nota, dia(-7));
      expect(ok(await confirmarVencimento(medico, nota, dia(-7), dia(-3)))).toBe(true);
      const extrato = async (arquivo_hash: string) => ok(await db.from('medico_extratos_importados').insert({
        user_id: medico, origem: 'ofx', arquivo_hash, total: 1, ultimo_dia: dia(-1),
      }).select('id, versao').single());
      const confirmar = async (id: string, opcoes: Record<string, unknown> = {}) => ok(await db.rpc('confirmar_cobertura_bancaria_medica', {
        p_user_id: medico, p_importacao: id, p_inicio: dia(-8), p_fim: dia(-1), p_periodo_conferido: true, ...opcoes,
      }));
      const saldo = async () => {
        const r = await db.rpc('saldo_cobravel_medico', { p_user_id: medico, p_nota: nota });
        semErro(r);
        return r.data;
      };
      const primeiro = await extrato('versao-1');
      expect(await confirmar(primeiro.id, { p_periodo_conferido: false })).toBe(false);
      expect(await confirmar(primeiro.id, { p_inicio: dia(0) })).toBe(false);
      expect(await confirmar(primeiro.id, { p_fim: dia(-2) })).toBe(false);
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(horaReal + 60_000);
      expect(await confirmar(primeiro.id)).toBe(true);
      expect(await saldo()).toBe(100);
      const [segundo] = await Promise.all([extrato('versao-2'), confirmar(primeiro.id)]);
      expect(segundo.versao).toBe(primeiro.versao + 1);
      expect(await saldo()).toBeNull();
      expect(await confirmar(primeiro.id)).toBe(false);
      vi.setSystemTime(horaReal - 60_000);
      expect(await confirmar(segundo.id)).toBe(true);
      expect(await saldo()).toBe(100);
      vi.stubEnv('AREA_MEDICA_AUTOMACOES_PILOTOS', medico);
      vi.stubEnv('AREA_MEDICA_COBRANCA_AUTO', 'true');
      vi.stubEnv('SMTP_HOST', 'capture.example.test');
      vi.stubEnv('SMTP_USER', 'smtp@example.test');
      vi.stubEnv('SMTP_PASSWORD', 'ficticio');
      vi.stubEnv('EMAIL_FROM', 'smtp@example.test');
      semErro(await db.from('medico_automacao_config').insert({ user_id: medico, estado: 'ativa' }));
      expect(await enviarPelaFila(medico, nota, 'cobranca_pagamento', 1, 'medico@example.test', async () => ({
        para: 'hospital@example.test', assunto: 'Cobrança fictícia', corpo: 'Somente teste', saldoCentavos: 10000,
      }))).toBe('enviado');
      expect(estado.emails).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      semErro(await db.auth.admin.deleteUser(medico));
    }
  });

  it('registra, corrige e estorna pagamentos manuais sem duplicar nem comprovar cobertura', async () => {
    const medico = await novoMedico();
    const outro = await novoMedico();
    const hoje = hojeEmBrasilia();
    const diaAtras = (dias: number) => hojeEmBrasilia(new Date(Date.now() - dias * 86_400_000));
    try {
      const hospital = ok(await db.from('medico_hospitais').insert({
        user_id: medico, nome: 'Hospital de Pagamento', cobrar_auto: true,
      }).select('id').single()).id;
      const nota = ok(await db.from('medico_demonstrativos').insert({
        user_id: medico, hospital_id: hospital, valor_total: 100, recebido_em: diaAtras(8), nota_emitida_em: diaAtras(8),
        nota_numero: 'NF-TESTE', tipo: 'hospital', nota_enviada_em: diaAtras(7), vencimento_em: diaAtras(3),
      }).select('id').single()).id;
      const base = { p_user_id: medico, p_requisicao: randomUUID(), p_hospital: hospital, p_nota: nota, p_data: hoje,
        p_valor: 30, p_observacao: 'Primeiro recebimento', p_anterior: null, p_motivo: null };
      const gravar = (dados: Record<string, unknown> = {}) => db.rpc('registrar_pagamento_manual_medico', { ...base, ...dados });
      const recebido = async () => (await carregarEstado(medico)).demonstrativos.find((item) => item.id === nota)?.recebido_alocado;
      expect((await gravar({ p_user_id: outro })).error).toMatchObject({ message: 'nota_pagamento_indisponivel' });
      const [a, b] = await Promise.all([gravar(), gravar()]);
      const primeiro = ok(a);
      expect(ok(b)).toBe(primeiro);
      expect(await recebido()).toBe(30);
      expect((await gravar({ p_requisicao: randomUUID() })).error).toMatchObject({ message: 'possivel_duplicidade_pagamento_manual' });
      expect((await gravar({ p_requisicao: randomUUID(), p_anterior: primeiro, p_valor: 101, p_motivo: 'Correção inválida' })).error).toBeTruthy();
      expect(await recebido()).toBe(30);
      expect(ok(await db.from('medico_movimentos').select('manual_estornado_em').eq('id', primeiro).single()).manual_estornado_em).toBeNull();
      const corrigido = ok(await gravar({ p_requisicao: randomUUID(), p_anterior: primeiro, p_valor: 45, p_motivo: 'Conferência do valor' }));
      expect(await recebido()).toBe(45);
      expect(ok(await db.from('medico_movimentos').select('manual_motivo_estorno').eq('id', primeiro).single()).manual_motivo_estorno).toBe('Conferência do valor');
      expect(ok(await db.from('medico_movimentos').select('manual_substitui').eq('id', corrigido).single()).manual_substitui).toBe(primeiro);
      expect((await db.rpc('importar_extrato_medico', { p_user_id: medico, p_hash: 'manual-duplicado', p_origem: 'csv',
        p_linhas: [{ data: hoje, valor: 45, chave: 'credito-do-banco', descricao: 'Crédito' }] })).error)
        .toMatchObject({ message: 'possivel_duplicidade_pagamento_manual' });
      const restante = ok(await gravar({ p_requisicao: randomUUID(), p_valor: 55 }));
      expect(await recebido()).toBe(100);
      expect(ok(await db.from('medico_extratos_importados').select('id').eq('user_id', medico))).toEqual([]);
      const extrato = ok(await db.from('medico_extratos_importados').insert({
        user_id: medico, arquivo_hash: 'extrato-para-estorno', origem: 'csv', total: 1, ultimo_dia: diaAtras(1),
      }).select('id').single());
      const confirmar = () => db.rpc('confirmar_cobertura_bancaria_medica', {
        p_user_id: medico, p_importacao: extrato.id, p_inicio: diaAtras(8), p_fim: diaAtras(1), p_periodo_conferido: true,
      }).then(ok);
      const saldo = async () => {
        const r = await db.rpc('saldo_cobravel_medico', { p_user_id: medico, p_nota: nota });
        semErro(r);
        return r.data;
      };
      expect(await confirmar()).toBe(true);
      expect(await saldo()).toBeNull();
      const estorno = { p_requisicao: null, p_nota: null, p_hospital: null, p_data: null, p_valor: null,
        p_observacao: null, p_anterior: restante, p_motivo: 'Crédito registrado por engano' };
      expect(ok(await gravar(estorno))).toBe(restante);
      expect(ok(await gravar(estorno))).toBe(restante);
      expect(await recebido()).toBe(45);
      expect(await saldo()).toBeNull();
      expect(await confirmar()).toBe(true);
      expect(await saldo()).toBe(55);
    } finally {
      semErro(await db.auth.admin.deleteUser(medico));
      semErro(await db.auth.admin.deleteUser(outro));
    }
  });

  it.each(['csv', 'ofx'])('confirma coincidências em %s sem duplicar e admite créditos distintos de mesmo valor e data', async (origem) => {
    const medico = await novoMedico();
    const hoje = hojeEmBrasilia();
    try {
      const hospital = ok(await db.from('medico_hospitais').insert({
        user_id: medico, nome: 'Hospital Conferência',
      }).select('id').single()).id;
      const notas = ok(await db.from('medico_demonstrativos').insert(['NF-1','NF-2'].map((nota_numero) => ({
        user_id: medico, hospital_id: hospital, valor_total: 100, recebido_em: hoje, nota_emitida_em: hoje, nota_numero, tipo: 'hospital',
      }))).select('id, nota_numero').order('nota_numero'));
      const manual = (id: string, distinto = false) => db.rpc('registrar_pagamento_manual_medico', {
        p_user_id: medico, p_requisicao: randomUUID(), p_hospital: hospital, p_nota: id, p_data: hoje, p_valor: 40,
        p_observacao: 'Crédito comprovado', p_anterior: null, p_motivo: null, p_confirmar_distinto: distinto,
      });
      const primeiro = ok(await manual(notas[0]!.id));
      expect((await manual(notas[1]!.id)).error?.message).toBe('possivel_duplicidade_pagamento_manual');
      const segundo = ok(await manual(notas[1]!.id, true));
      const arquivo = origem === 'csv'
        ? `conta;id;data;valor;descricao\nConta;1;${hoje};40.00;Crédito 1\nConta;2;${hoje};40.00;Crédito 2`
        : `<OFX><CURDEF>BRL<BANKACCTFROM><BANKID>001<ACCTID>123</BANKACCTFROM><BANKTRANLIST>${[1,2].map((i) =>
          `<STMTTRN><FITID>${i}<DTPOSTED>${hoje.replaceAll('-', '')}<TRNAMT>40.00<NAME>Crédito ${i}</STMTTRN>`).join('')}</BANKTRANLIST></OFX>`;
      const linhas = lerExtratoPersistente(arquivo, origem as 'csv' | 'ofx');
      const importar = (p_conferencia: object[] = []) => db.rpc('importar_extrato_medico', {
        p_user_id: medico, p_hash: hashExtrato(arquivo), p_origem: origem, p_linhas: linhas, p_conferencia,
      });
      const conflito = (await importar()).error;
      expect(conflito?.message).toBe('possivel_duplicidade_pagamento_manual');
      const pendencias = JSON.parse(conflito?.details ?? '[]') as { chave: string; candidatos: { id: string }[] }[];
      expect(pendencias).toHaveLength(2);
      expect(pendencias[0]?.candidatos.map((c) => c.id)).toEqual(expect.arrayContaining([primeiro, segundo]));
      expect(ok(await db.from('medico_extratos_importados').select('id').eq('user_id', medico))).toEqual([]);
      const decisoes = linhas.map((l, i) => ({ chave: l.chave, candidatos: [primeiro, segundo], pagamento_id: i ? null : primeiro, distinto: !!i }));
      expect((await importar(decisoes.map((d) => ({ ...d, candidatos: [primeiro] })))).error?.message).toBe('possivel_duplicidade_pagamento_manual');
      const importacoes = await Promise.all([importar(decisoes), importar(decisoes)]);
      expect(importacoes.map(ok).sort()).toEqual([0, 2]);
      const movimentos = ok(await db.from('medico_movimentos').select('id, transacao_id, manual_confirmado_por, manual_estornado_em').eq('user_id', medico));
      const vinculado = movimentos.find((m) => m.transacao_id === linhas[0]?.chave);
      expect(movimentos.find((m) => m.id === primeiro)?.manual_confirmado_por).toBe(vinculado?.id);
      expect(movimentos.find((m) => m.id === segundo)?.manual_estornado_em).toBeNull();
      expect((await carregarEstado(medico)).demonstrativos.map((d) => d.recebido_alocado)).toEqual([40,40]);
      expect(ok(await db.from('medico_alocacoes').select('movimento_id').eq('user_id', medico).is('estornado_em', null))
        .map((a) => a.movimento_id)).toEqual(expect.arrayContaining([vinculado?.id, segundo]));
    } finally {
      semErro(await db.auth.admin.deleteUser(medico));
    }
  });

  it('mantém a mesma cirurgia ao cancelar e remarcar e impede conciliação e disparos antes da confirmação', async () => {
    const medico = await novoMedico();
    const outro = await novoMedico();
    const hoje = hojeEmBrasilia();
    const amanha = new Date(Date.parse(`${hoje}T12:00:00Z`) + 86400_000).toISOString().slice(0, 10);
    const passado = new Date(Date.parse(`${hoje}T12:00:00Z`) - 120 * 86400_000).toISOString().slice(0, 10);
    try {
      const hospital = ok(await db.from('medico_hospitais').insert({
        user_id: medico, nome: 'Hospital da Agenda', razao_social: 'Hospital da Agenda', cnpj: CNPJ_ALFANUMERICO_SINTETICO,
        email: 'hospital@example.test', email_cobrancas: 'hospital@example.test', cobrar_auto: true, pedido_nota_automatico: true,
        prazo_demonstrativo_fonte: 'Contrato fictício de demonstrativos',
      }).select('id').single()).id;
      const dados = { hospital_id: hospital, paciente: 'Paciente Agenda', procedimento: 'Procedimento fictício', hora: '09:00' };
      const [futura, pendente] = await criarCirurgias(medico, [
        CirurgiaSchema.parse({ ...dados, data: amanha }),
        CirurgiaSchema.parse({ ...dados, paciente: 'Paciente Pendente', data: passado, confirmar: true }),
      ]);
      expect(futura!.confirmar).toBe(true);
      expect((await db.from('medico_cirurgias').update({ confirmar: false }).eq('id', pendente!.id)).error)
        .toMatchObject({ message: 'cirurgia_alteracao_protegida' });
      expect((await db.from('medico_cirurgias').delete().eq('id', futura!.id)).error)
        .toMatchObject({ message: 'cirurgia_exclusao_protegida' });
      expect((await db.from('medico_cirurgias').update({ cobrada_em: hoje }).eq('id', pendente!.id)).error)
        .toMatchObject({ message: 'cirurgia_nao_realizada' });
      expect((await db.from('medico_hospitais').delete().eq('id', hospital)).error)
        .toMatchObject({ message: 'cirurgia_exclusao_protegida' });
      await expect(atualizarCirurgia(outro, futura!.id, { acao: 'cancelar' })).rejects.toThrow('não encontrada');
      await expect(atualizarCirurgia(medico, futura!.id, { acao: 'confirmar' })).rejects.toThrow('data marcada');
      await atualizarCirurgia(medico, futura!.id, { acao: 'cancelar' });
      expect((await carregarEstado(medico)).cirurgias.find((c) => c.id === futura!.id)?.cancelada_em).toBeTruthy();
      await atualizarCirurgia(medico, futura!.id, { acao: 'editar', data: hoje, hora: '15:00' });
      const remarcada = ok(await db.from('medico_cirurgias').select('id, data, hora, cancelada_em, historico_agenda').eq('id', futura!.id).single());
      expect(remarcada).toMatchObject({ id: futura!.id, data: hoje, hora: '15:00', cancelada_em: null,
        historico_agenda: [{ acao: 'cancelar' }, { acao: 'editar', data_anterior: amanha }] });
      const concorrentes = await Promise.allSettled([
        atualizarCirurgia(medico, futura!.id, { acao: 'editar', hora: '17:00', revisao_agenda: 2 }),
        atualizarCirurgia(medico, futura!.id, { acao: 'cancelar', revisao_agenda: 2 }),
      ]);
      expect(concorrentes.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(concorrentes.find((r) => r.status === 'rejected')).toMatchObject({ reason: expect.objectContaining({ message: expect.stringContaining('alterada em outra ação') }) });
      await expect(apagar(medico, 'cirurgias', futura!.id, 2)).rejects.toThrow('alterada em outra ação');
      await apagar(medico, 'cirurgias', futura!.id, 3);
      expect((await carregarEstado(medico)).cirurgias.map((c) => c.id)).toEqual([pendente!.id]);

      const item = { data: passado, paciente: pendente!.paciente, procedimento: dados.procedimento, convenio: '', valor: 100 };
      const entrada = { hospital_id: hospital, recebido_em: hoje, referencia: passado.slice(0, 7), itens: [item], valor_total: 100, criar_faltantes: true };
      await expect(criarDemonstrativo(medico, entrada)).rejects.toThrow('Confirme na Agenda');
      expect((await carregarEstado(medico)).demonstrativos).toHaveLength(0);

      for (const [nome, valor] of Object.entries({
        APP_ENV: 'production',
        AREA_MEDICA_AUTOMACOES: 'true',
        AREA_MEDICA_SOLICITAR_DEMONSTRATIVO_AUTO: 'true',
        AREA_MEDICA_PEDIDOS_NOTA_AUTO: 'true',
        AREA_MEDICA_AUTOMACOES_PILOTOS: medico,
        RESEND_INBOUND_DOMAIN: 'ficticio.example.test',
        SMTP_HOST: 'capture.example.test',
        SMTP_USER: 'smtp@example.test',
        SMTP_PASSWORD: 'somente-teste',
        EMAIL_FROM: 'smtp@example.test',
      })) vi.stubEnv(nome, valor);
      semErro(await db.from('medico_automacao_config').insert({ user_id: medico, estado: 'ativa' }));
      semErro(await db.from('medico_config').insert({
        user_id: medico, empresa_nome: 'Médico Fictício', empresa_cnpj: CNPJ_NUMERICO_SINTETICO, contador_email: 'contador@example.test',
      }));
      expect(await executarFluxoEmail(medico, await carregarEstado(medico), hoje)).toMatchObject({ demonstrativos: 0 });

      // Um vínculo legado no JSON, sem FK, também retém o pedido ao contador.
      const [pendenteLegado] = await criarCirurgias(medico, [
        CirurgiaSchema.parse({ ...dados, paciente: 'Paciente Legado', data: passado, confirmar: true }),
      ]);
      const legado = ok(await db.from('medico_demonstrativos').insert({
        user_id: medico, hospital_id: hospital, recebido_em: hoje, referencia: entrada.referencia, valor_total: 100,
        itens: [{ ...item, paciente: pendenteLegado!.paciente, cirurgia_id: pendenteLegado!.id }],
      }).select('id').single());
      expect(await executarPedidosDeNota(medico, await carregarEstado(medico))).toBe(0);
      await expect(apagar(medico, 'cirurgias', pendenteLegado!.id)).rejects.toThrow('vínculos');
      await expect(apagar(medico, 'demonstrativos', legado.id)).rejects.toThrow('cirurgias vinculadas');
      expect(ok(await db.from('medico_outbox').select('id').eq('user_id', medico))).toHaveLength(0);
      expect(estado.emails).toHaveLength(0);
      await atualizarCirurgia(medico, pendente!.id, { acao: 'confirmar' });
      await atualizarCirurgia(medico, pendente!.id, { acao: 'confirmar' });
      let conciliacaoProtegida = false;
      estado.antesDeAceitarSmtp = async () => {
        await expect(criarDemonstrativo(medico, entrada)).rejects.toThrow('está em envio');
        conciliacaoProtegida = true;
      };
      expect(await executarFluxoEmail(medico, await carregarEstado(medico), hoje)).toMatchObject({ demonstrativos: 1 });
      expect(conciliacaoProtegida).toBe(true);
      estado.antesDeAceitarSmtp = undefined;
      const vinculo = await criarDemonstrativo(medico, entrada);
      expect(vinculo).toMatchObject({ casadas: 1, criadas: 0 });
      await expect(apagar(medico, 'demonstrativos', vinculo.id)).rejects.toThrow('cirurgias vinculadas');
      expect((await db.from('medico_cirurgias').update({ data: amanha }).eq('id', pendente!.id)).error).toBeTruthy();
      expect((await db.from('medico_cirurgias').update({ cancelada_em: new Date().toISOString() }).eq('id', pendente!.id)).error).toBeTruthy();
      expect((await carregarEstado(medico)).cirurgias).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: pendente!.id, confirmar: false }),
        expect.objectContaining({ id: pendenteLegado!.id, confirmar: true }),
      ]));
      expect(await executarPedidosDeNota(medico, await carregarEstado(medico))).toBe(1);
      expect(estado.emails.map((email) => email.to)).toEqual(['hospital@example.test', 'contador@example.test']);
    } finally {
      vi.unstubAllEnvs();
      await db.auth.admin.deleteUser(medico);
      await db.auth.admin.deleteUser(outro);
    }
  });

  it('retém divergências ambíguas e valida glosa, destinatário, respostas e pausa da fila', async () => {
    const medico = await novoMedico();
    const outro = await novoMedico();
    const hospital = randomUUID();
    const nota = randomUUID();
    const dia = (off: number) => hojeEmBrasilia(new Date(Date.now() + off * 86_400_000));
    const para = 'financeiro@hospital.example.test';
    try {
      for (const [nome, valor] of Object.entries({
        APP_ENV: 'production', AREA_MEDICA_AUTOMACOES: 'true', AREA_MEDICA_AUTOMACOES_PILOTOS: medico,
        AREA_MEDICA_DOCUMENTOS_ESCOPO: 'demonstrativos', AREA_MEDICA_QUESTIONAR_DIVERGENCIA_AUTO: 'true',
        RESEND_INBOUND_DOMAIN: 'captura.example.test', SMTP_HOST: 'capture.example.test',
        SMTP_USER: 'captura@example.test', SMTP_PASSWORD: 'ficticio', EMAIL_FROM: 'captura@example.test',
      })) vi.stubEnv(nome, valor);
      semErro(await db.from('medico_automacao_config').insert({ user_id: medico, estado: 'ativa' }));
      semErro(await db.from('medico_hospitais').insert({ id: hospital, user_id: medico, nome: 'Hospital fictício',
        email: 'contato@hospital.example.test', cobrar_auto: true, cobrar_intervalo: 1 }));
      semErro(await db.from('medico_demonstrativos').insert({ id: nota, user_id: medico, hospital_id: hospital,
        tipo: 'hospital', valor_total: 170, referencia: '10/2026', recebido_em: dia(-5) }));
      const rodar = async () => executarFluxoEmail(medico, await carregarEstado(medico));
      const conferir = (id: string) => db.rpc('confirmar_condicao_hospitalar_medica', {
        p_user_id: id, p_id: nota, p_confirmacao: { tipo: 'divergencia', motivo: 'glosa', fonte: 'Glosa no protocolo fictício' },
      });
      expect((await rodar()).divergencias).toBe(0);
      expect(ok(await conferir(medico))).toBe(false);
      semErro(await db.from('medico_hospitais').update({ email_financeiro: para }).eq('id', hospital));
      expect(ok(await conferir(outro))).toBe(false);
      expect(ok(await conferir(medico))).toBe(true);
      semErro(await db.from('medico_hospitais').update({ email_financeiro: 'outro@hospital.example.test' }).eq('id', hospital));
      expect((await rodar()).divergencias).toBe(0);
      semErro(await db.from('medico_hospitais').update({ email_financeiro: para }).eq('id', hospital));
      semErro(await db.from('medico_outbox').update({ proxima_em: new Date(0).toISOString() }).eq('demonstrativo_id', nota));
      semErro(await db.from('medico_automacao_config').update({ estado: 'pausada' }).eq('user_id', medico));
      expect((await rodar()).divergencias).toBe(0);
      expect(estado.emails).toHaveLength(0);
      semErro(await db.from('medico_automacao_config').update({ estado: 'ativa' }).eq('user_id', medico));
      expect((await rodar()).divergencias).toBe(1);
      expect(estado.emails[0]).toMatchObject({ to: para, text: expect.stringContaining('glosa registrada') });
      expect(estado.emails[0]?.attachments).toBeUndefined();
      const resposta = randomUUID();
      semErro(await db.from('medico_entradas').insert({
        id: resposta, user_id: medico, origem_id: resposta, canal: 'email', texto: 'Em conferência pelo hospital.',
        autenticacao_consultada: true, remetente_verificado: para,
        processar_em: new Date(0).toISOString(), anexos_listados: true, anexos_resend: [],
        cabecalhos_medicos: { 'in-reply-to': estado.emails[0]?.messageId },
      }));
      await processarDocumentosRecebidos();
      const vinculo = ok(await db.from('medico_entradas').select('referencia_outbox,tratado_em').eq('id', resposta).single());
      expect(vinculo).toMatchObject({ referencia_outbox: expect.any(String), tratado_em: null });
      expect((await carregarEstado(medico)).demonstrativos[0]?.contestacao_aberta).toBe(true);
      expect((await rodar()).divergencias).toBe(0);
    } finally {
      vi.unstubAllEnvs();
      await db.auth.admin.deleteUser(medico);
      await db.auth.admin.deleteUser(outro);
    }
  });

  it('executa o fluxo fiscal e financeiro agendado até a quitação sem repetir mensagens', async () => {
    const medico = await novoMedico();
    const naoPiloto = await novoMedico();
    const hospital = randomUUID();
    const remetente = 'hospital@ficticio.example.test';
    const contador = 'contador@ficticio.example.test';
    const emitente = CNPJ_NUMERICO_SINTETICO;
    const tomador = CNPJ_ALFANUMERICO_SINTETICO;
    const chave = CHAVE_NFSE_SINTETICA;
    const hoje = hojeEmBrasilia();
    const dia = (dias: number) => new Date(Date.parse(`${hoje}T12:00:00Z`) + dias * 86400_000).toISOString().slice(0,10);
    const xml = XML_NFSE_SINTETICO;
    let brutoCentavos = 700_000;
    let totalConsultasFiscais = 0;
    let revalidacaoDesatualizada = false;
    const anexos = new Map<string, { mime: string; nome: string; bytes: Buffer }>();
    const redeLocal = globalThis.fetch;
    for (const [nome, valor] of Object.entries({
      APP_ENV: 'production', AREA_MEDICA_AUTOMACOES: 'true', AREA_MEDICA_DOCUMENTOS_AUTO: 'true',
      AREA_MEDICA_PEDIDOS_NOTA_AUTO: 'true', AREA_MEDICA_ENCAMINHAMENTO_FISCAL_AUTO: 'true',
      AREA_MEDICA_COBRANCA_AUTO: 'true', AREA_MEDICA_AUTOMACOES_PILOTOS: medico,
      RESEND_API_KEY: 'ficticio', RESEND_INBOUND_DOMAIN: 'ficticio.example.test',
      SMTP_HOST: 'capture.example.test', SMTP_USER: 'smtp@ficticio.example.test', SMTP_PASSWORD: 'ficticio',
      EMAIL_FROM: 'smtp@ficticio.example.test', AREA_MEDICA_VALIDACAO_FISCAL_URL: 'https://fiscal.example.test/',
      AREA_MEDICA_VALIDACAO_FISCAL_TOKEN: 'ficticio',
    })) vi.stubEnv(nome, valor);
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin === 'http://127.0.0.1:54321') return redeLocal(input, init);
      if (url.hostname === 'fiscal.example.test') {
        totalConsultasFiscais++;
        return Promise.resolve(Response.json({
          chave, sha256: createHash('sha256').update(xml).digest('hex'), situacao: 'autorizada',
          ambiente: 'producao', consultadaEm: new Date(Date.now() - (revalidacaoDesatualizada && totalConsultasFiscais === 3 ? 180_000 : 0)).toISOString(),
          emitenteCnpj: emitente, tomadorCnpj: tomador, tomadorRazaoSocial: 'Hospital Itaipu',
          numero: '321', emitidaEm: hoje, brutoCentavos, liquidoCentavos: brutoCentavos, retencoesCentavos: 0, competencia: '2026-11-01',
        }));
      }
      const id = url.pathname.split('/').at(-1)!;
      const original = anexos.get(id);
      if (!original) throw new Error('Anexo inesperado');
      if (url.hostname === 'anexos.example.test') return Promise.resolve(new Response(Uint8Array.from(original.bytes)));
      if (url.hostname !== 'api.resend.com') throw new Error('Host inesperado no teste');
      return Promise.resolve(Response.json({ id, filename: original.nome, content_type: original.mime, download_url: `https://anexos.example.test/${id}` }));
    });
    const email = async (de: string, nome: string, mime: string, bytes: Buffer, resposta?: string) => {
      const id = randomUUID();
      anexos.set(id, { nome, mime, bytes });
      semErro(await db.from('medico_entradas').insert({
        id, user_id: medico, canal: 'email', origem_id: id, texto: '', processar_em: new Date(0).toISOString(),
        autenticacao_consultada: true, remetente_verificado: de, anexos_listados: true,
        anexos_resend: [{ id, filename: nome, content_type: mime }],
        ...(resposta ? { cabecalhos_medicos: { 'in-reply-to': resposta } } : {}),
      }));
      return id;
    };
    const rodar = async () => {
      semErro(await db.from('medico_automacao_config').update({ proxima_execucao_em: new Date(0).toISOString() }).eq('user_id', medico));
      return executarAutomacoesAgendadas();
    };
    const fila = async () => ok(await db.from('medico_outbox').select('acao,status,rodada').eq('user_id', medico).order('rodada'));
    try {
      semErro(await db.from('medico_hospitais').insert({
        id: hospital, user_id: medico, nome: 'Hospital Itaipu', razao_social: 'Hospital Itaipu', email: remetente,
        cnpj: tomador, email_notas: remetente, prazo_pagamento_dias: 3, cobrar_intervalo: 1, pedido_nota_automatico: true, encaminhar_nota_auto: true,
      }));
      semErro(await db.from('medico_config').insert({
        user_id: medico, empresa_nome: 'Empresa médica fictícia', empresa_cnpj: CNPJ_INVALIDO_SINTETICO,
        contador_email: contador, documentos_auto: true,
      }));
      semErro(await db.from('medico_automacao_config').insert([medico, naoPiloto].map((id) => ({
        user_id: id, estado: 'ativa', proxima_execucao_em: new Date(0).toISOString(),
      }))));
      const outraEntrada = randomUUID();
      semErro(await db.from('medico_entradas').insert({
        id: outraEntrada, user_id: naoPiloto, canal: 'email', origem_id: outraEntrada, texto: 'Documento fictício',
        autenticacao_consultada: true, remetente_verificado: contador, anexos_listados: true,
        processar_em: new Date(0).toISOString(),
      }));
      const planilha = '01_planilha_cirurgias_teste.xlsx';
      const previa = await criarPreviaImportacao(medico, { nome: planilha, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buf: await readFile(`tests/fixtures/medico/${planilha}`) }, { tipo: 'cirurgias', hospital_id: hospital, competencia: '2026-11' });
      await confirmarImportacao(medico, previa.id);
      const pdf = '02_demonstrativo_novembro_teste.pdf';
      await email(remetente, pdf, 'application/pdf', await readFile(`tests/fixtures/medico/${pdf}`));
      await rodar();
      expect(ok(await db.from('medico_entradas').select('leitura').eq('id', outraEntrada).single()).leitura).toBeNull();
      expect(ok(await db.from('medico_automacao_execucoes').select('id').eq('user_id', naoPiloto))).toHaveLength(0);
      expect(ok(await db.from('medico_outbox').select('id').eq('user_id', naoPiloto))).toHaveLength(0);
      expect(await processarDocumentoSobDemanda(medico, outraEntrada)).toBe(false);
      expect(await processarDocumentoSobDemanda(naoPiloto, outraEntrada)).toBe(true);
      expect(ok(await db.from('medico_entradas').select('leitura').eq('id', outraEntrada).single()).leitura).not.toBeNull();
      semErro(await db.from('medico_automacao_config').update({ estado: 'pausada' }).eq('user_id', naoPiloto));
      expect(await executarAutomacao(naoPiloto, 'manual')).toBe('executada');
      expect(ok(await db.from('medico_automacao_config').select('estado').eq('user_id', naoPiloto).single()).estado).toBe('pausada');
      const estadoInicial = await carregarEstado(medico);
      const nota = estadoInicial.demonstrativos[0]!.id;
      expect(estadoInicial.cirurgias.filter((c) => !c.demonstrativo_id)).toHaveLength(2);
      expect(estadoInicial.config.empresa_cnpj).toBe(CNPJ_INVALIDO_SINTETICO);
      expect(estado.emails).toHaveLength(0);
      expect(await fila()).toHaveLength(0);
      vi.stubEnv('AREA_MEDICA_DOCUMENTOS_ESCOPO', 'demonstrativos');
      vi.stubEnv('AREA_MEDICA_DOCUMENTOS_PILOTOS', medico);
      vi.stubEnv('AREA_MEDICA_RECEBER_NOTA_CONTADOR', 'true');
      semErro(await db.from('medico_config').update({ empresa_cnpj: emitente }).eq('user_id', medico));
      await rodar();
      expect(estado.emails).toHaveLength(0);
      vi.stubEnv('AREA_MEDICA_CONTADOR_A_PARTIR_DE', '2099-01-01T00:00:00Z');
      await rodar();
      expect(estado.emails).toHaveLength(0);
      vi.stubEnv('AREA_MEDICA_CONTADOR_A_PARTIR_DE', new Date(Date.now() - 3600_000).toISOString());
      vi.stubEnv('AREA_MEDICA_RECEBER_NOTA_CONTADOR', 'false');
      await rodar();
      expect(estado.emails).toHaveLength(0);
      vi.stubEnv('AREA_MEDICA_RECEBER_NOTA_CONTADOR', 'true');
      const notaOriginal = estadoInicial.demonstrativos[0]!;
      const c = estadoInicial.cirurgias.find((cirurgia) => cirurgia.demonstrativo_id === nota)!;
      semErro(await db.from('medico_demonstrativos').update({ conferencia_documental: true }).eq('id', nota));
      await rodar();
      expect(estado.emails).toHaveLength(0);
      semErro(await db.from('medico_demonstrativos').update({ conferencia_documental: false }).eq('id', nota));
      semErro(await db.from('medico_hospitais').update({ razao_social: '' }).eq('id', hospital));
      await rodar();
      expect(estado.emails).toHaveLength(0);
      semErro(await db.from('medico_hospitais').update({ razao_social: 'Hospital Itaipu' }).eq('id', hospital));
      semErro(await db.from('medico_config').update({ contador_email: '' }).eq('user_id', medico));
      await rodar();
      expect(estado.emails).toHaveLength(0);
      semErro(await db.from('medico_config').update({ contador_email: contador }).eq('user_id', medico));
      semErro(await db.from('medico_demonstrativos').update({
        valor_total: notaOriginal.valor_total + 1,
        itens: notaOriginal.itens.map((i) => i.cirurgia_id === c.id ? { ...i, valor: (i.valor ?? 0) + 1 } : i),
      }).eq('id', nota));
      await rodar();
      expect(estado.emails).toHaveLength(0);
      semErro(await db.from('medico_demonstrativos').update({ itens: notaOriginal.itens, valor_total: notaOriginal.valor_total }).eq('id', nota));
      await rodar();
      expect(estado.emails).toHaveLength(1);
      expect(estado.emails[0]?.text).toContain('nota fiscal anexada');
      expect(estado.emails[0]?.attachments).toBeUndefined();
      expect(estado.emails[0]?.to).toBe(contador);
      expect(estado.emails[0]?.subject).toContain('11/2026');
      const pedido = ok(await db.from('medico_outbox').select('enviado_em, provedor_id').eq('user_id', medico).eq('acao', 'pedido_nota').single());
      expect(pedido).toMatchObject({ enviado_em: expect.any(String), provedor_id: estado.emails[0]?.messageId });
      const referencia = estado.emails[0]?.messageId;
      const recebido = await email(contador, 'nota-ficticia.pdf', 'application/pdf', PDF_NFSE_SINTETICO, referencia);
      const duplicado = await email(contador, 'nota-ficticia.pdf', 'application/pdf', PDF_NFSE_SINTETICO, referencia);
      const assuntoSemCabecalho = await email(contador, 'nota-ficticia.pdf', 'application/pdf', PDF_NFSE_SINTETICO);
      semErro(await db.from('medico_entradas').update({ assunto: estado.emails[0]?.subject }).eq('id', assuntoSemCabecalho));
      const intruso = await email('intruso@example.test', 'nota-ficticia.pdf', 'application/pdf', PDF_NFSE_SINTETICO, referencia);
      await rodar();
      const idPedido = referencia?.replace(/^<|@.*$/g, '');
      for (const id of [recebido, duplicado]) {
        expect(ok(await db.from('medico_entradas').select('referencia_outbox,leitura,tratado_em').eq('id', id).single()))
          .toMatchObject({ referencia_outbox: idPedido, leitura: { demonstrativoSugerido: nota }, tratado_em: null });
      }
      for (const id of [intruso, assuntoSemCabecalho]) {
        expect(ok(await db.from('medico_entradas').select('referencia_outbox').eq('id', id).single()).referencia_outbox).toBeNull();
      }
      expect(ok(await db.from('medico_demonstrativos').select('nota_emitida_em,chave_fiscal').eq('id', nota).single()))
        .toMatchObject({ nota_emitida_em: null, chave_fiscal: null });
      expect(totalConsultasFiscais).toBe(0);
      expect(estado.emails).toHaveLength(1);
      semErro(await db.from('medico_entradas').update({ tratado_em: new Date().toISOString() }).in('id', [recebido, duplicado, assuntoSemCabecalho, intruso]));
      vi.stubEnv('AREA_MEDICA_VALIDAR_NOTA_AUTO', 'true');
      const alheio = await email('intruso@example.test', 'nfse.xml', 'application/xml', xml, referencia);
      const semReferencia = await email(contador, 'nfse.xml', 'application/xml', xml, `<${randomUUID()}@2bsupply.ia.br>`);
      const invalido = await email(contador, 'invalido.xml', 'application/xml', XML_NFSE_INVALIDO, referencia);
      await rodar();
      expect(totalConsultasFiscais).toBe(0);
      expect(estado.emails).toHaveLength(1);
      semErro(await db.from('medico_entradas').update({ tratado_em: new Date().toISOString() }).eq('user_id', medico).in('id', [alheio, semReferencia, invalido]));
      brutoCentavos = 690_000;
      const divergente = await email(contador, 'nfse.xml', 'application/xml', xml, referencia);
      await rodar();
      expect(totalConsultasFiscais).toBe(1);
      expect(ok(await db.from('medico_entradas').select('leitura, tratado_em').eq('id', divergente).single())).toMatchObject({
        leitura: { demonstrativoSugerido: nota, motivo: expect.stringContaining('divergem') }, tratado_em: null,
      });
      expect(estado.emails).toHaveLength(1);
      semErro(await db.from('medico_entradas').update({ tratado_em: new Date().toISOString() }).eq('id', divergente));
      brutoCentavos = 700_000;
      await email(contador, 'nota-ficticia.pdf', 'application/pdf', PDF_NFSE_SINTETICO, referencia);
      await rodar();
      expect(estado.emails).toHaveLength(1);
      const pendentes = ok(await db.from('medico_entradas').select('id, leitura').eq('user_id', medico).is('tratado_em', null));
      expect(pendentes).toMatchObject([{
        leitura: { tipo: 'nota', demonstrativoSugerido: nota, valorDocumento: 7000 },
      }]);
      semErro(await db.from('medico_entradas').update({ tratado_em: new Date().toISOString() }).eq('id', pendentes[0]!.id));
      vi.stubEnv('AREA_MEDICA_ENCAMINHAMENTO_FISCAL_AUTO', 'false');
      await email(contador, 'nfse.xml', 'application/xml', xml, estado.emails[0]?.messageId);
      await rodar();
      expect(estado.emails).toHaveLength(1);
      expect(totalConsultasFiscais).toBe(2);
      expect(ok(await db.from('medico_nota_evidencias').select('revalidada_em').eq('user_id', medico).single()).revalidada_em).toBeNull();
      expect((await carregarEstado(medico)).demonstrativos[0]?.fiscal_validada).toBe(true);
      vi.stubEnv('AREA_MEDICA_ENCAMINHAMENTO_FISCAL_AUTO', 'true');
      revalidacaoDesatualizada = true;
      await rodar();
      expect(estado.emails).toHaveLength(1);
      expect(totalConsultasFiscais).toBe(3);
      revalidacaoDesatualizada = false;
      semErro(await db.from('medico_outbox').update({ proxima_em: new Date(0).toISOString() }).eq('user_id', medico).eq('acao', 'envio_nota'));
      await rodar();
      expect(estado.emails).toHaveLength(2);
      expect(estado.emails[1]?.to).toBe(remetente);
      expect(estado.emails[1]?.text).toContain('Competência: 11/2026');
      expect(estado.emails[1]?.text).toContain('Referência do demonstrativo: 11/2026');
      expect(estado.emails[1]?.text).not.toContain('Paciente');
      expect(Buffer.from(estado.emails[1]!.attachments![0]!.content)).toEqual(xml);
      expect(totalConsultasFiscais).toBe(4);
      expect(ok(await db.from('medico_nota_evidencias').select('modo,sha256,revalidada_em').eq('user_id', medico).single()))
        .toMatchObject({ modo: 'independente', sha256: createHash('sha256').update(xml).digest('hex'), revalidada_em: expect.any(String) });
      expect((await carregarEstado(medico)).demonstrativos[0]).toMatchObject({
        id: nota, hospital_id: hospital, referencia: '11/2026', nota_numero: '321', nota_enviada_em: hoje, vencimento_em: dia(3),
      });
      const repetido = await email(contador, 'nfse.xml', 'application/xml', xml, referencia);
      await rodar();
      expect(estado.emails).toHaveLength(2);
      expect((await fila()).filter((m) => m.acao === 'envio_nota')).toHaveLength(1);
      expect(ok(await db.from('medico_entradas').select('tratado_em').eq('id', repetido).single()).tratado_em).toBeNull();

      semErro(await db.from('medico_hospitais').update({ cobrar_auto: true, email_cobrancas: remetente }).eq('id', hospital));
      semErro(await db.from('medico_demonstrativos').update({ nota_emitida_em: dia(-7), nota_enviada_em: dia(-7), vencimento_em: dia(-4) }).eq('id', nota));
      semErro(await db.from('medico_outbox').update({ enviado_em: `${dia(-7)}T15:00:00Z` })
        .eq('user_id', medico).eq('acao', 'envio_nota'));

      await rodar();
      expect((await fila()).filter((m) => m.acao === 'cobranca_pagamento')).toHaveLength(0);
      const chaves = new Map<string, string>();
      const criarExtrato = async (id: string, valor: number) => {
        const csv = extratoSintetico(dia(-1), id, valor);
        const linhas = lerExtratoPersistente(csv, 'csv');
        chaves.set(id, linhas[0]!.chave);
        return ok(await db.rpc('importar_extrato_medico', {
          p_user_id: medico, p_hash: hashExtrato(csv), p_origem: 'csv', p_linhas: linhas,
        }));
      };
      const cobertura = async () => {
        const ultimo = ok(await db.from('medico_extratos_importados').select('id').eq('user_id', medico).order('versao', { ascending: false }).limit(1).single());
        expect(ok(await db.rpc('confirmar_cobertura_bancaria_medica', {
          p_user_id: medico, p_importacao: ultimo.id, p_inicio: dia(-8), p_fim: dia(-1), p_periodo_conferido: true,
        }))).toBe(true);
      };
      const alocar = async (chave: string, valor: number) => {
        const movimento = ok(await db.from('medico_movimentos').select('id').eq('user_id', medico).eq('transacao_id', chaves.get(chave)!).single());
        semErro(await db.rpc('conciliar_movimento_medico', {
          p_user_id: medico, p_movimento_id: movimento.id, p_partes: [{ demonstrativo_id: nota, valor }],
        }));
      };
      expect(await criarExtrato('debito-tarifa', -10)).toBe(1);
      await rodar();
      expect((await fila()).filter((m) => m.acao === 'cobranca_pagamento')).toHaveLength(0);
      await cobertura();
      semErro(await db.from('medico_extratos_importados').update({
        cobertura_confirmada_em: new Date(Date.now() - 25 * 3600_000).toISOString(),
      }).eq('user_id', medico));
      await rodar();
      expect((await fila()).filter((m) => m.acao === 'cobranca_pagamento')).toHaveLength(0);
      await cobertura();
      semErro(await db.from('medico_hospitais').update({ cobrar_tolerancia: 2 }).eq('id', hospital));
      for (const vencimento_em of [dia(1), dia(-1)]) {
        semErro(await db.from('medico_demonstrativos').update({ vencimento_em }).eq('id', nota));
        await rodar();
        expect((await fila()).filter((m) => m.acao === 'cobranca_pagamento')).toHaveLength(0);
      }
      semErro(await db.from('medico_demonstrativos').update({ vencimento_em: dia(-2) }).eq('id', nota));
      await rodar();
      expect((await fila()).filter((m) => m.acao === 'cobranca_pagamento')).toHaveLength(0);
      expect(ok(await confirmarVencimento(medico, nota, dia(-7), dia(-2)))).toBe(true);
      await rodar();
      expect(estado.emails.filter((e) => e.subject.startsWith('Pagamento da nota'))[0]?.text).toMatch(/7\.000,00/);
      await rodar();
      expect((await fila()).filter((m) => m.acao === 'cobranca_pagamento')).toHaveLength(1);
      semErro(await db.from('medico_outbox').update({ enviado_em: `${dia(-2)}T12:00:00Z` })
        .eq('user_id', medico).eq('acao', 'cobranca_pagamento').eq('rodada', 1));
      const resposta = randomUUID();
      semErro(await db.from('medico_entradas').insert({
        id: resposta, user_id: medico, origem_id: resposta, canal: 'email', texto: 'Vamos pagar no próximo lote.',
        autenticacao_consultada: true, remetente_verificado: remetente,
        processar_em: new Date(0).toISOString(), anexos_listados: true, anexos_resend: [],
        cabecalhos_medicos: { 'in-reply-to': estado.emails.find((e) => e.subject.startsWith('Pagamento da nota'))!.messageId },
      }));
      await rodar();
      expect((await carregarEstado(medico)).demonstrativos[0]).toMatchObject({ contestacao_aberta: true, recebido_alocado: 0 });
      expect((await fila()).filter((m) => m.acao === 'cobranca_pagamento')).toHaveLength(1);
      semErro(await db.from('medico_entradas').update({ tratado_em: new Date().toISOString() }).eq('id', resposta));
      semErro(await db.from('medico_demonstrativos').update({ contestacao_aberta: false }).eq('id', nota));
      expect(await criarExtrato('credito-1', 2000)).toBe(1);
      await cobertura();
      await rodar();
      expect((await fila()).filter((m) => m.acao === 'cobranca_pagamento')).toHaveLength(1);
      await alocar('credito-1', 2000);
      await Promise.all([rodar(), rodar()]);
      const cobranca = estado.emails.filter((e) => e.subject.startsWith('Pagamento da nota'));
      expect(cobranca).toHaveLength(2);
      expect(cobranca[1]?.text).toMatch(/5\.000,00/);
      semErro(await db.from('medico_hospitais').update({ cobrar_limite: 2 }).eq('id', hospital));
      semErro(await db.from('medico_outbox').update({ enviado_em: `${dia(-2)}T12:00:00Z` })
        .eq('user_id', medico).eq('acao', 'cobranca_pagamento').eq('rodada', 2));
      await rodar();
      expect((await fila()).filter((m) => m.acao === 'cobranca_pagamento')).toHaveLength(2);
      semErro(await db.from('medico_hospitais').update({ cobrar_limite: 3 }).eq('id', hospital));
      expect(await criarExtrato('credito-1', 2000)).toBe(0);
      expect(await criarExtrato('credito-2', 5000)).toBe(1);
      await alocar('credito-2', 5000);
      await cobertura();
      await rodar();
      expect((await fila()).filter((m) => m.acao === 'cobranca_pagamento')).toEqual([
        { acao: 'cobranca_pagamento', status: 'enviado', rodada: 1 },
        { acao: 'cobranca_pagamento', status: 'enviado', rodada: 2 },
      ]);
      expect((await carregarEstado(medico)).demonstrativos[0]?.recebido_alocado).toBe(7000);
      expect(ok(await db.from('medico_automacao_atividades').select('resultado').eq('user_id', medico)
        .eq('automacao', 'Fluxo de e-mail')).some((atividade) => /1 cobrança/.test(atividade.resultado))).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      semErro(await db.auth.admin.deleteUser(medico));
      semErro(await db.auth.admin.deleteUser(naoPiloto));
    }
  }, 60_000);

  it('confirma o horário do pedido uma vez e preserva envios históricos e outras ações', async () => {
    const medico = await novoMedico();
    const outro = await novoMedico();
    try {
      const hospital = ok(await db.from('medico_hospitais')
        .insert({ user_id: medico, nome: 'Hospital de teste' }).select('id').single());
      const nota = ok(await db.from('medico_demonstrativos').insert({
        user_id: medico, hospital_id: hospital.id, valor_total: 100, tipo: 'hospital', recebido_em: hojeEmBrasilia(),
      }).select('id').single());
      const fila = ok(await db.from('medico_outbox').insert([
        { acao: 'pedido_nota', status: 'processando', rodada: 1 },
        { acao: 'pedido_nota', status: 'enviado', rodada: 2 },
        { acao: 'lembrete_contador', status: 'processando', rodada: 1 },
      ].map((item) => ({ ...item, user_id: medico, demonstrativo_id: nota.id }))).select('id, acao, status, rodada'));
      const atual = fila.find((f) => f.acao === 'pedido_nota' && f.rodada === 1)!;
      const anterior = fila.find((f) => f.acao === 'pedido_nota' && f.rodada === 2)!;
      const lembrete = fila.find((f) => f.acao === 'lembrete_contador')!;
      const confirmar = (userId: string, id: string, provedor: string) =>
        db.rpc('confirmar_pedido_nota_medico', { p_user_id: userId, p_id: id, p_provedor_id: provedor }).then(ok);
      const consultar = async (id: string) => ok(await db.from('medico_outbox').select('status, provedor_id, enviado_em').eq('id', id).single());
      expect(await confirmar(outro, atual.id, 'outra-conta')).toBe(false);
      expect(await confirmar(medico, anterior.id, 'legado')).toBe(false);
      expect(await confirmar(medico, lembrete.id, 'acao-incorreta')).toBe(false);
      const resultados = await Promise.all(['primeiro', 'segundo'].map((provedor) => confirmar(medico, atual.id, provedor)));
      expect(resultados.filter(Boolean)).toHaveLength(1);
      const confirmada = await consultar(atual.id);
      expect(confirmada).toMatchObject({ status: 'enviado', enviado_em: expect.any(String), provedor_id: resultados[0] ? 'primeiro' : 'segundo' });
      expect(hojeEmBrasilia(new Date(confirmada.enviado_em))).toBe(hojeEmBrasilia());
      expect(await confirmar(medico, atual.id, 'repetido')).toBe(false);
      expect(await consultar(atual.id)).toEqual(confirmada);
      expect(await consultar(anterior.id)).toMatchObject({ status: 'enviado', enviado_em: null });
      expect(await consultar(lembrete.id)).toMatchObject({ status: 'processando', enviado_em: null });
      expect(ok(await db.from('medico_demonstrativos').select('nota_pedida_em').eq('id', nota.id).single()).nota_pedida_em).toBe(hojeEmBrasilia());
    } finally {
      semErro(await db.auth.admin.deleteUser(medico));
      semErro(await db.auth.admin.deleteUser(outro));
    }
  });

  it('envia o PDF apenas após autorização manual para o destinatário exato e registra vencimento', async () => {
    const medico = await novoMedico();
    const contador = 'contador@example.test';
    const hoje = hojeEmBrasilia();
    let original: Awaited<ReturnType<typeof documento>> | undefined;
    try {
      for (const [nome, valor] of Object.entries({
        AREA_MEDICA_AUTOMACOES_PILOTOS: medico, AREA_MEDICA_ENCAMINHAMENTO_FISCAL_AUTO: 'true',
        AREA_MEDICA_ENCAMINHAMENTO_MANUAL_AUTO: 'true', RESEND_INBOUND_DOMAIN: 'example.test',
        EMAIL_FROM: 'captura@example.test', SMTP_HOST: 'capture.example.test', SMTP_USER: 'captura@example.test', SMTP_PASSWORD: 'ficticio',
      })) vi.stubEnv(nome, valor);
      const hospital = ok(await db.from('medico_hospitais').insert({
        user_id: medico, nome: 'Hospital de conferência', razao_social: 'Hospital de conferência',
        cnpj: CNPJ_ALFANUMERICO_SINTETICO, email: 'hospital@example.test', email_notas: 'hospital@example.test', encaminhar_nota_auto: true,
      }).select('id').single());
      semErro(await db.from('medico_config').insert({
        user_id: medico, contador_email: contador, empresa_nome: 'Prestador fictício', empresa_cnpj: CNPJ_NUMERICO_SINTETICO,
      }));
      semErro(await db.from('medico_automacao_config').insert({ user_id: medico, estado: 'ativa' }));
      const nota = ok(await db.from('medico_demonstrativos').insert({
        user_id: medico, hospital_id: hospital.id, tipo: 'hospital', recebido_em: hoje, nota_pedida_em: hoje, valor_total: 7000,
      }).select('id').single());
      original = await documento(medico, PDF_NFSE_SINTETICO, true);
      semErro(await db.from('medico_documentos').update({ mime: 'application/pdf' }).eq('user_id', medico).eq('id', original.id));
      const entrada = randomUUID();
      semErro(await db.from('medico_entradas').insert({
        id: entrada, user_id: medico, origem_id: entrada, canal: 'email', texto: '',
        autenticacao_consultada: true, remetente_verificado: contador, processar_em: null,
        leitura: { tipo: 'nota', demonstrativoSugerido: nota.id }, anexos_guardados: [{ id: original.id, tipo: 'nota' }],
      }));
      const confirmar = (total: number, destinatario = 'hospital@example.test') => db.rpc('vincular_evidencia_nota_medica', {
        p_user_id: medico, p_entrada: entrada, p_documento: original!.id,
        p_numero: '321', p_data: hoje, p_total: total, p_liquido: 7000,
        p_sha256: createHash('sha256').update(PDF_NFSE_SINTETICO).digest('hex'),
        p_destinatario: destinatario, p_fiscal: null, p_fonte: null,
      }).then(ok);
      expect(await confirmar(6900)).toBe(false);
      expect(await confirmar(7000, 'outro@example.test')).toBe(false);
      expect(await confirmar(7000)).toBe(true);
      expect(await confirmar(7000)).toBe(false);
      expect(ok(await db.from('medico_demonstrativos').select('chave_fiscal, nota_emitida_em').eq('id', nota.id).single()))
        .toMatchObject({ chave_fiscal: null, nota_emitida_em: hoje });
      expect(await encaminharNota(medico, nota.id)).toBe('ignorado');
      expect(estado.emails).toHaveLength(0);
      semErro(await db.from('medico_hospitais').update({ email_notas: 'novo-destino@example.test' }).eq('id', hospital.id));
      semErro(await db.from('medico_outbox').update({ proxima_em: new Date(0).toISOString() }).eq('user_id', medico));
      expect(await encaminharNota(medico, nota.id, undefined, true)).toBe('ignorado');
      expect(estado.emails).toHaveLength(0);
      semErro(await db.from('medico_hospitais').update({ email_notas: 'hospital@example.test' }).eq('id', hospital.id));
      semErro(await db.from('medico_outbox').update({ proxima_em: new Date(0).toISOString() }).eq('user_id', medico));
      await Promise.all([encaminharNota(medico, nota.id, undefined, true), encaminharNota(medico, nota.id, undefined, true)]);
      expect(estado.emails).toHaveLength(1);
      expect(estado.emails[0]?.to).toBe('hospital@example.test');
      expect(ok(await db.from('medico_outbox').select('modo_envio_nota').eq('user_id', medico).single()).modo_envio_nota).toBe('autorizado');
      expect(Buffer.from(estado.emails[0]!.attachments![0]!.content)).toEqual(PDF_NFSE_SINTETICO);
      expect(ok(await db.from('medico_nota_evidencias').select('modo,fonte,revalidada_em').eq('user_id', medico).single()))
        .toEqual({ modo: 'manual', fonte: null, revalidada_em: null });
      expect(ok(await db.from('medico_demonstrativos').select('nota_enviada_em,vencimento_em').eq('id', nota.id).single()))
        .toMatchObject({ nota_enviada_em: hoje, vencimento_em: expect.any(String) });
    } finally {
      if (original) await db.storage.from('medico-documentos').remove([original.caminho]);
      vi.unstubAllEnvs();
      semErro(await db.auth.admin.deleteUser(medico));
    }
  });

  it('só lembra o contador nos prazos, respeita flags e contestações e impede duplicidade concorrente', async () => {
    const medico = await novoMedico();
    const outro = await novoMedico();
    const hospital = randomUUID();
    const nota = randomUUID();
    const contador = 'contador@example.test';
    const base = new Date();
    const dia = (dias: number) => hojeEmBrasilia(new Date(base.getTime() + dias * 86_400_000));
    const rodar = async (dias: number, userId = medico) => executarFluxoEmail(userId, await carregarEstado(userId), dia(dias));
    const contar = () => estado.emails.filter((m) => m.subject.startsWith('Lembrete de emissão')).length;
    const configurar = async (dados: Record<string, unknown>) => semErro(await db.from('medico_demonstrativos').update(dados).eq('id', nota));
    try {
      for (const [nome, valor] of Object.entries({
        AREA_MEDICA_AUTOMACOES_PILOTOS: medico, AREA_MEDICA_LEMBRETES_CONTADOR_AUTO: 'true', AREA_MEDICA_COBRANCA_AUTO: 'false',
        RESEND_INBOUND_DOMAIN: 'example.test',
        SMTP_HOST: 'capture.example.test', SMTP_USER: 'captura@example.test', SMTP_PASSWORD: 'ficticio', EMAIL_FROM: 'captura@example.test',
      })) vi.stubEnv(nome, valor);
      semErro(await db.from('medico_hospitais').insert({
        id: hospital, user_id: medico, nome: 'Hospital fictício', email: 'hospital@example.test',
        razao_social: 'Hospital fictício', cnpj: CNPJ_ALFANUMERICO_SINTETICO,
        lembrete_contador_auto: true, contador_prazo: 3, contador_intervalo: 7, contador_limite: 2,
      }));
      semErro(await db.from('medico_config').insert({
        user_id: medico, empresa_nome: 'Prestador fictício', empresa_cnpj: CNPJ_NUMERICO_SINTETICO, contador_email: contador,
      }));
      semErro(await db.from('medico_automacao_config').insert({ user_id: medico, estado: 'ativa' }));
      semErro(await db.from('medico_demonstrativos').insert({
        id: nota, user_id: medico, hospital_id: hospital, valor_total: 7000, tipo: 'hospital', recebido_em: dia(-2), nota_pedida_em: dia(0),
      }));
      const pedido = ok(await db.from('medico_outbox').insert({
        user_id: medico, demonstrativo_id: nota, acao: 'pedido_nota', status: 'enviado', enviado_em: base.toISOString(), destinatario: contador,
      }).select('id').single());
      expect((await rodar(2)).lembretes).toBe(0);
      expect((await rodar(3, outro)).lembretes).toBe(0);
      vi.stubEnv('AREA_MEDICA_LEMBRETES_CONTADOR_AUTO', 'false');
      expect((await rodar(3)).lembretes).toBe(0);
      vi.stubEnv('AREA_MEDICA_LEMBRETES_CONTADOR_AUTO', 'true');
      semErro(await db.from('medico_automacao_config').update({ estado: 'pausada' }).eq('user_id', medico));
      expect((await rodar(3)).lembretes).toBe(0);
      semErro(await db.from('medico_automacao_config').update({ estado: 'ativa' }).eq('user_id', medico));
      semErro(await db.from('medico_hospitais').update({ lembrete_contador_auto: false }).eq('id', hospital));
      expect((await rodar(3)).lembretes).toBe(0);
      semErro(await db.from('medico_hospitais').update({ lembrete_contador_auto: true }).eq('id', hospital));
      expect(contar()).toBe(0);
      await Promise.all([rodar(3), rodar(3)]);
      expect(contar()).toBe(1);
      expect(estado.emails[0]).toMatchObject({ to: contador, inReplyTo: `<${pedido.id}@2bsupply.ia.br>` });
      const fila = () => db.from('medico_outbox').select('rodada, status, enviado_em')
        .eq('user_id', medico).eq('acao', 'lembrete_contador').order('rodada').then(ok);
      expect(await fila()).toMatchObject([{ rodada: 1, status: 'enviado', enviado_em: expect.any(String) }]);
      semErro(await db.from('medico_outbox').update({ enviado_em: `${dia(3)}T15:00:00Z` })
        .eq('user_id', medico).eq('acao', 'lembrete_contador').eq('rodada', 1));
      expect((await rodar(9)).lembretes).toBe(0);
      const resposta = randomUUID();
      semErro(await db.from('medico_entradas').insert({
        id: resposta, user_id: medico, canal: 'email', origem_id: resposta, texto: '',
        autenticacao_consultada: true, remetente_verificado: contador, referencia_outbox: pedido.id,
      }));
      expect((await rodar(10)).lembretes).toBe(0);
      semErro(await db.from('medico_entradas').update({ tratado_em: new Date().toISOString() }).eq('id', resposta));
      await configurar({ contestacao_aberta: true });
      expect((await rodar(10)).lembretes).toBe(0);
      await configurar({ contestacao_aberta: false, nota_emitida_em: dia(0) });
      expect((await rodar(10)).lembretes).toBe(0);
      await configurar({ nota_emitida_em: null });
      await Promise.all([rodar(10), rodar(10)]);
      expect(contar()).toBe(2);
      expect(await fila()).toMatchObject([
        { rodada: 1, status: 'enviado', enviado_em: expect.any(String) },
        { rodada: 2, status: 'enviado', enviado_em: expect.any(String) },
      ]);
      expect((await rodar(40)).lembretes).toBe(0);
      expect(contar()).toBe(2);
      expect(ok(await db.from('medico_outbox').select('id').eq('user_id', outro))).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      semErro(await db.auth.admin.deleteUser(medico));
      semErro(await db.auth.admin.deleteUser(outro));
    }
  }, 30_000);

  it.each([
    ['quitação durante a preparação', { valor_pago: 100 }, 'cancelado', 'preparacao'],
    ['contestação durante a preparação', { contestacao_aberta: true }, 'cancelado', 'preparacao'],
    ['pagamento parcial durante a preparação', { valor_pago: 30 }, 'pendente', 'preparacao'],
    ['registro manual durante a preparação', 'manual', 'pendente', 'preparacao'],
    ['estorno manual durante a preparação', 'estorno', 'pendente', 'preparacao'],
    ['correção manual durante a preparação', 'correcao', 'pendente', 'preparacao'],
    ['quitação com SMTP em andamento e aceite', { valor_pago: 100 }, 'enviado', 'smtp-aceita'],
    ['pagamento parcial com SMTP em andamento e aceite', 'manual', 'enviado', 'smtp-aceita'],
    ['novo extrato com SMTP em andamento e aceite', 'importacao', 'enviado', 'smtp-aceita'],
    ['quitação com SMTP em andamento e recusa temporária', { valor_pago: 100 }, 'cancelado', 'smtp-recusa'],
  ] as const)('mantém a fila consistente com %s', async (_caso, mudanca, situacao, fase) => {
    const medico = await novoMedico();
    const hospital = randomUUID();
    const nota = randomUUID();
    const diasAtras = (dias: number) => hojeEmBrasilia(new Date(Date.now() - dias * 86400_000));
    const para = 'hospital@example.test';
    try {
      for (const [nome, valor] of Object.entries({
        AREA_MEDICA_AUTOMACOES_PILOTOS: medico, AREA_MEDICA_COBRANCA_AUTO: 'true',
        SMTP_HOST: 'capture.example.test', SMTP_USER: 'captura@example.test', SMTP_PASSWORD: 'ficticio',
        EMAIL_FROM: 'captura@example.test',
      })) vi.stubEnv(nome, valor);
      semErro(await db.from('medico_hospitais').insert({
        id: hospital, user_id: medico, nome: 'Hospital teste', email_cobrancas: para, cobrar_auto: true,
      }));
      semErro(await db.from('medico_automacao_config').insert({ user_id: medico, estado: 'ativa' }));
      semErro(await db.from('medico_demonstrativos').insert({
        id: nota, user_id: medico, hospital_id: hospital, tipo: 'hospital', valor_total: 100,
        recebido_em: diasAtras(8), nota_emitida_em: diasAtras(7), nota_numero: 'NF-CONCORRENCIA',
        nota_enviada_em: diasAtras(6), vencimento_em: diasAtras(3),
      }));
      await simularNotaAceita(medico, nota, diasAtras(6));
      expect(ok(await confirmarVencimento(medico, nota, diasAtras(6), diasAtras(3)))).toBe(true);
      const gravar = (dados: Record<string, unknown> = {}) => db.rpc('registrar_pagamento_manual_medico', {
        p_user_id: medico, p_requisicao: randomUUID(), p_hospital: hospital, p_nota: nota, p_data: diasAtras(1),
        p_valor: 30, p_observacao: '', p_anterior: null, p_motivo: null, ...dados,
      });
      const comOriginal = mudanca === 'estorno' || mudanca === 'correcao';
      const original = comOriginal ? ok(await gravar({ p_valor: 20 })) : null;
      const extrato = ok(await db.from('medico_extratos_importados').insert({
        user_id: medico, arquivo_hash: 'cobertura-teste', origem: 'ofx', total: 1, ultimo_dia: diasAtras(1),
        cobertura_inicio: diasAtras(8), cobertura_fim: diasAtras(1),
      }).select('id').single());
      expect(ok(await db.rpc('confirmar_cobertura_bancaria_medica', {
        p_user_id: medico, p_importacao: extrato.id, p_inicio: diasAtras(8), p_fim: diasAtras(1), p_periodo_conferido: true,
      }))).toBe(true);
      expect(ok(await db.rpc('saldo_cobravel_medico', { p_user_id: medico, p_nota: nota }))).toBe(comOriginal ? 80 : 100);
      const pronto = Promise.withResolvers<void>();
      const continuar = Promise.withResolvers<void>();
      if (fase !== 'preparacao') {
        estado.antesDeAceitarSmtp = async () => {
          pronto.resolve();
          await continuar.promise;
          if (fase === 'smtp-recusa') throw Object.assign(new Error('SMTP recusou'), { responseCode: 451 });
        };
      }
      const enviar = (saldoCentavos: number, rodada = 1) => enviarPelaFila(medico, nota, 'cobranca_pagamento', rodada,
        'medico@example.test', async () => {
          if (fase === 'preparacao') {
            pronto.resolve();
            await continuar.promise;
          }
          return { para, assunto: 'Saldo', corpo: String(saldoCentavos), saldoCentavos };
        });
      const tentativa = enviar(comOriginal ? 8_000 : 10_000);
      await Promise.race([pronto.promise, tentativa]);
      try {
        if (mudanca === 'manual') {
          semErro(await gravar());
        } else if (mudanca === 'estorno') {
          semErro(await gravar({ p_anterior: original, p_nota: null, p_motivo: 'Estorno conferido' }));
        } else if (mudanca === 'correcao') {
          semErro(await gravar({ p_anterior: original, p_valor: 25, p_motivo: 'Correção conferida' }));
        } else if (mudanca === 'importacao') {
          expect(ok(await db.rpc('importar_extrato_medico', {
            p_user_id: medico, p_hash: 'extrato-durante-smtp', p_origem: 'csv',
            p_linhas: [{ chave: 'novo-debito', data: diasAtras(1), valor: -1, descricao: 'Tarifa de teste' }],
          }))).toBe(1);
        } else {
          semErro(await db.from('medico_demonstrativos').update(mudanca).eq('id', nota));
        }
      } finally {
        continuar.resolve();
      }
      const fila = async () => ok(await db.from('medico_outbox').select('status, despacho_em, tentativas').eq('user_id', medico).eq('acao', 'cobranca_pagamento').eq('rodada', 1).single());
      if (fase !== 'preparacao') {
        expect(await tentativa).toBe(fase === 'smtp-aceita' ? 'enviado' : 'falhou');
        expect(await fila()).toEqual({
          status: situacao, tentativas: 1, despacho_em: fase === 'smtp-aceita' ? expect.any(String) : null,
        });
        expect(estado.emails).toHaveLength(fase === 'smtp-aceita' ? 1 : 0);
        if (mudanca === 'importacao' || mudanca === 'manual') {
          const saldo = await db.rpc('saldo_cobravel_medico', { p_user_id: medico, p_nota: nota });
          semErro(saldo);
          expect(saldo.data).toBe(mudanca === 'importacao' ? null : 70);
          expect(await enviar(10_000, 2)).toBe('ignorado');
          expect(estado.emails).toHaveLength(1);
        }
        return;
      }
      expect(await tentativa).toBe('ignorado');
      expect(estado.emails).toHaveLength(0);
      expect(await fila()).toEqual({ status: situacao, despacho_em: null, tentativas: 0 });
      if (mudanca === 'estorno' || mudanca === 'correcao') {
        const saldo = await db.rpc('saldo_cobravel_medico', { p_user_id: medico, p_nota: nota });
        semErro(saldo);
        expect(saldo.data).toBeNull();
      } else if (situacao === 'pendente') {
        expect(await enviar(10_000)).toBe('ignorado');
        expect(estado.emails).toHaveLength(0);
        expect(await enviar(7_000)).toBe('enviado');
        expect(estado.emails.map((email) => email.text)).toEqual(['7000']);
        expect(await fila()).toMatchObject({ status: 'enviado', despacho_em: expect.any(String), tentativas: 1 });
      }
    } finally {
      estado.antesDeAceitarSmtp = undefined;
      vi.unstubAllEnvs();
      semErro(await db.auth.admin.deleteUser(medico));
    }
  }, 30_000);
  afterEach(() => {
    estado.falharSegundaParte = false;
    estado.falharLimpeza = false;
  });

  async function entradaDoTeste(userId: string, remetente = 'teste@hospital.example.test') {
    const id = randomUUID();
    const lease = new Date(Date.now() + 10 * 60_000).toISOString();
    semErro(await db.from('medico_entradas').insert({
      id, user_id: userId, canal: 'email', origem_id: id, texto: '',
      processar_em: lease, remetente_verificado: remetente, autenticacao_consultada: true,
    }));
    return { id, lease };
  }

  it('libera o cadastro somente após a confirmação, inclusive para uma cópia idêntica do mesmo médico', async () => {
    const medico = await novoMedico();
    const outro = await novoMedico();
    const hospital = randomUUID();
    const bytes = await readFile('tests/fixtures/medico/01_planilha_cirurgias_teste.xlsx');
    const xlsx = { nome: 'cirurgias.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buf: bytes };
    semErro(await db.from('medico_hospitais').insert({ id: hospital, user_id: medico, nome: 'Hospital Itaipu' }));
    const modelo = await guardarDocumento(medico, xlsx, 'modelo_pendencias', null);
    expect(await consultarDocumentosDoInicio(medico)).toEqual({ total: 0, pendentes: [] });
    const original = await guardarDocumento(medico, xlsx, 'cirurgias', null);
    const copia = await guardarDocumento(medico, { ...xlsx, nome: 'outra-copia.xlsx' }, 'cirurgias', null);
    const independente = await guardarDocumento(outro, xlsx, 'cirurgias', null);
    const pendentes = async () => (await consultarDocumentosDoInicio(medico)).pendentes.sort();
    expect(await pendentes()).toEqual([original.id, copia.id].sort());
    const previa = await prepararOriginalGuardado(medico, original.id);
    if (previa.estado !== 'aguardando_conferencia' || !previa.previa) throw new Error('Prévia esperada');
    expect(await marcarEntradasTratadas(medico, [previa.previa.id])).toBe(true);
    expect(ok(await db.from('medico_entradas').select('tratado_em').eq('id', previa.previa.id).single()).tratado_em).toBeNull();
    expect(await prepararOriginalGuardado(medico, copia.id)).toMatchObject({ estado: 'duplicado' });
    expect(await pendentes()).toEqual([original.id, copia.id].sort());
    await confirmarImportacao(medico, previa.previa.id);
    expect(await consultarDocumentosDoInicio(medico)).toEqual({ total: 2, pendentes: [] });
    expect(await consultarDocumentosDoInicio(outro)).toEqual({ total: 1, pendentes: [independente.id] });
    expect(await linkDoDocumento(medico, original.id)).toBeTruthy();
    expect(await linkDoDocumento(medico, copia.id)).toBeTruthy();
    expect(await linkDoDocumento(medico, modelo.id)).toBeTruthy();
    expect(ok(await db.from('medico_cirurgias').select('id').eq('user_id', medico))).toHaveLength(5);
    expect(estado.emails).toHaveLength(0);
  }, 30_000);

  it('reutiliza os originais guardados no primeiro acesso e protege a importação entre canais', async () => {
    const medico = await novoMedico();
    const outro = await novoMedico();
    const hospital = randomUUID();
    const remetente = 'teste@hospital.example.test';
    const arquivo = async (nome: string) => ({
      nome, mime: nome.endsWith('.pdf') ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buf: await readFile(`tests/fixtures/medico/${nome}`),
    });
    const xlsx = await arquivo('01_planilha_cirurgias_teste.xlsx');
    const pdf = await arquivo('02_demonstrativo_novembro_teste.pdf');
    semErro(await db.from('medico_hospitais').insert({ id: hospital, user_id: medico, nome: 'Hospital Itaipu', email: remetente }));
    expect((await db.from('medico_hospitais').insert({ user_id: medico, nome: 'HOSPITAL ITAIPU' })).error?.message)
      .toBe('hospital_medico_duplicado');
    const original = await guardarDocumento(medico, xlsx, 'cirurgias', null);
    const demonstrativo = await guardarDocumento(medico, pdf, 'demonstrativo', null);
    await expect(prepararOriginalGuardado(outro, original.id)).rejects.toThrow('original não está disponível');
    expect(await linkDoDocumento(outro, demonstrativo.id)).toBeNull();
    const antes = await prepararOriginalGuardado(medico, demonstrativo.id);
    if (antes.estado !== 'aguardando_conferencia' || !antes.previa) throw new Error('Prévia esperada');
    expect(antes.previa.linhas.every((l) => l.situacao === 'necessita_conferencia')).toBe(true);
    await expect(confirmarImportacao(medico, antes.previa.id)).rejects.toThrow('correspondências ambíguas');

    const previa = await prepararOriginalGuardado(medico, original.id);
    if (previa.estado !== 'aguardando_conferencia' || !previa.previa) throw new Error('Prévia esperada');
    expect(previa.previa).toMatchObject({ documento: { id: original.id }, hospital_id: hospital, competencia: '2026-11', quantidade: 5, valor_total: 10_000 });
    await confirmarImportacao(medico, previa.previa.id);
    await expect(criarPreviaImportacao(medico, xlsx, { tipo: 'cirurgias', hospital_id: hospital, competencia: '11/2026' })).rejects.toThrow('mesmo arquivo');
    await expect(prepararOriginalGuardado(medico, original.id)).resolves.toMatchObject({ estado: 'duplicado' });
    const reprocessado = await prepararOriginalGuardado(medico, demonstrativo.id);
    if (reprocessado.estado !== 'aguardando_conferencia' || !reprocessado.previa) throw new Error('Prévia esperada');
    expect(reprocessado.previa).toMatchObject({ id: antes.previa.id, documento: { id: demonstrativo.id }, valor_total: 7000 });
    await confirmarImportacao(medico, reprocessado.previa.id);
    const base = await carregarEstado(medico);
    expect(base.cirurgias).toHaveLength(5);
    expect(base.cirurgias.reduce((total, cirurgia) => total + Number(cirurgia.valor), 0)).toBe(10_000);
    expect(base.cirurgias.filter((cirurgia) => cirurgia.demonstrativo_id)).toHaveLength(3);
    expect(base.demonstrativos.map((d) => d.valor_total)).toEqual([7000]);
    expect(base.documentos.map((d) => d.id).sort()).toEqual([original.id, demonstrativo.id].sort());
    expect(base.documentos.every((d) => d.origem === 'avulso' && !('caminho' in d))).toBe(true);
    const { id: email } = await entradaDoTeste(medico, remetente);
    const anexo = { id: 'anexo', filename: pdf.nome, content_type: pdf.mime };
    semErro(await db.from('medico_entradas').update({ anexos_resend: [anexo], anexos_listados: true,
      processar_em: null }).eq('id', email));
    const fetchLocal = globalThis.fetch;
    vi.stubEnv('RESEND_API_KEY', 'ficticio');
    try {
      vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.origin === 'http://127.0.0.1:54321') return fetchLocal(input, init);
        if (url.hostname === 'api.resend.com') return Promise.resolve(Response.json({ ...anexo, download_url: 'https://anexos.example.test/original' }));
        if (url.hostname === 'anexos.example.test') return Promise.resolve(new Response(Uint8Array.from(pdf.buf)));
        throw new Error('Destino não autorizado no teste.');
      });
      expect(await processarDocumentoSobDemanda(medico, email)).toBe(true);
      expect(ok(await db.from('medico_entradas').select('leitura').eq('id', email).single()).leitura.motivo).toMatch(/Arquivo duplicado/);
      expect((await carregarEstado(medico)).demonstrativos).toHaveLength(1);
      expect(ok(await db.from('medico_outbox').select('id').eq('user_id', medico))).toHaveLength(0);
      expect(estado.emails).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  }, 30_000);

  it('importa e concilia os três originais por upload, protege os arquivos e inclui os registros no backup', async () => {
    const medico = await novoMedico();
    const outro = await novoMedico();
    const hospital = randomUUID();
    const planilha = '01_planilha_cirurgias_teste.xlsx';
    const novembro = '02_demonstrativo_novembro_teste.pdf';
    const dezembro = '03_demonstrativo_complementar_dezembro_teste.pdf';
    semErro(await db.from('medico_hospitais').insert({ id: hospital, user_id: medico, nome: 'Hospital Itaipu' }));
    const arquivo = async (nome: string) => ({
      nome,
      mime: nome.endsWith('.pdf') ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buf: await readFile(`tests/fixtures/medico/${nome}`),
    });
    const previa = async (nome: string, competencia: string) => criarPreviaImportacao(medico, await arquivo(nome), {
      tipo: nome.endsWith('.xlsx') ? 'cirurgias' : 'demonstrativo', hospital_id: hospital, competencia,
    });
    const saldos = async () => {
      const dados = await carregarEstado(medico);
      const linhas = linhasDaConciliacao(dados);
      return {
        linhas, demonstrativos: dados.demonstrativos,
        previsto: linhas.reduce((total, linha) => total + (linha.previsto ?? 0), 0),
        autorizado: linhas.reduce((total, linha) => total + (linha.autorizado ?? 0), 0),
        pendentes: linhas.filter((linha) => linha.autorizado === null),
      };
    };
    const divergente = await previa(planilha, '2026-12');
    expect(divergente.motivo).toMatch(/diverge/);
    await expect(confirmarImportacao(medico, divergente.id)).rejects.toThrow('diverge');
    const inicial = await previa(planilha, '2026-11');
    expect(inicial).toMatchObject({ quantidade: 5, valor_total: 10_000, motivo: null });
    expect(inicial.id).toBe(divergente.id);
    expect(inicial.documento.id).toBe(divergente.documento.id);
    expect(inicial.linhas.every((linha) => linha.situacao === 'novo')).toBe(true);
    expect((await saldos()).linhas).toHaveLength(0);
    await expect(confirmarImportacao(outro, inicial.id)).rejects.toThrow('Importação não encontrada');
    await expect(linkDoDocumento(outro, inicial.documento.id)).resolves.toBeNull();
    const caminho = ok(await db.from('medico_documentos').select('caminho').eq('id', inicial.documento.id).single()).caminho;
    const original = ok(await db.storage.from('medico-documentos').download(caminho));
    expect(Buffer.from(await original.arrayBuffer())).toEqual((await arquivo(planilha)).buf);
    expect((await fetch(db.storage.from('medico-documentos').getPublicUrl(caminho).data.publicUrl)).ok).toBe(false);
    const link = await linkDoDocumento(medico, inicial.documento.id);
    expect(link && (await fetch(link)).ok).toBe(true);

    const confirmacoes = await Promise.allSettled([confirmarImportacao(medico, inicial.id), confirmarImportacao(medico, inicial.id)]);
    expect(confirmacoes.filter((resultado) => resultado.status === 'fulfilled')).toHaveLength(1);
    expect((await saldos())).toMatchObject({ previsto: 10_000, autorizado: 0 });
    await expect(previa(planilha, '11/2026')).rejects.toThrow('mesmo arquivo');

    const parcial = await previa(novembro, '11/2026');
    expect(parcial).toMatchObject({ quantidade: 3, valor_total: 7_000, motivo: null });
    await confirmarImportacao(medico, parcial.id);
    const meio = await saldos();
    expect(meio).toMatchObject({ previsto: 10_000, autorizado: 7_000 });
    expect(meio.pendentes.map((linha) => linha.identificador).sort()).toEqual(['TESTE-004', 'TESTE-005']);
    expect(meio.pendentes.reduce((total, linha) => total + (linha.previsto ?? 0), 0)).toBe(3_000);

    const complementar = await previa(dezembro, '2026-12');
    expect(complementar).toMatchObject({ quantidade: 2, valor_total: 3_000, motivo: null });
    semErro(await db.from('medico_entradas').update({ processar_em: new Date(0).toISOString() }).eq('id', complementar.id));
    await confirmarImportacao(medico, complementar.id);
    const fim = await saldos();
    expect(fim).toMatchObject({ previsto: 10_000, autorizado: 10_000, pendentes: [] });
    expect(fim.linhas.map((linha) => linha.data).sort()).toEqual([3, 6, 12, 19, 25].map((dia) => `2026-11-${String(dia).padStart(2, '0')}`));
    expect(fim.demonstrativos).toHaveLength(2);
    expect(fim.demonstrativos.every((item) => item.pago_em === null && item.nota_emitida_em === null)).toBe(true);
    expect((await carregarEstado(outro)).cirurgias).toHaveLength(0);

    const partes: Buffer[] = [];
    for await (const parte of criarPacoteDeDados(medico)) partes.push(Buffer.from(parte));
    const zip = await JSZip.loadAsync(Buffer.concat(partes));
    const entradas = JSON.parse((await zip.file('registros/medico_entradas.json')?.async('string'))!);
    expect(entradas).toHaveLength(3);
    expect(entradas.every((item: { canal: string }) => item.canal === 'upload')).toBe(true);
    for (const item of [inicial, parcial, complementar]) {
      const nome = item.documento.nome;
      expect(await zip.file(`documentos/${item.documento.id}-${nome}`)?.async('nodebuffer')).toEqual((await arquivo(nome)).buf);
    }
    const operacao = randomUUID();
    await expect(reiniciarDados(medico, operacao)).resolves.toMatchObject({ contagens: { procedimentos: 5, demonstrativos: 2, documentos: 3, entradas: 3 } });
    expect((await saldos()).linhas).toHaveLength(0);
    await expirar(medico, operacao);
  }, 90_000);

  it('cancela a prévia cujo upload chega ao Storage depois da reinicialização', async () => {
    const medico = await novoMedico();
    const hospital = randomUUID();
    const nome = '01_planilha_cirurgias_teste.xlsx';
    const buf = await readFile(`tests/fixtures/medico/${nome}`);
    semErro(await db.from('medico_hospitais').insert({ id: hospital, user_id: medico, nome: 'Hospital Itaipu' }));
    const fetchLocal = globalThis.fetch;
    let iniciou!: () => void;
    let liberar!: () => void;
    const iniciouUpload = new Promise<void>((resolve) => { iniciou = resolve; });
    const aguardarReset = new Promise<void>((resolve) => { liberar = resolve; });
    let caminho = '';
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const prefixo = `/storage/v1/object/medico-documentos/${medico}/`;
      if (init?.method === 'POST' && url.pathname.startsWith(prefixo)) {
        caminho = decodeURIComponent(url.pathname.slice('/storage/v1/object/medico-documentos/'.length));
        iniciou();
        await aguardarReset;
      }
      return fetchLocal(input, init);
    });
    const importacao = criarPreviaImportacao(medico, {
      nome, buf, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }, { tipo: 'cirurgias', hospital_id: hospital, competencia: '11/2026' });
    const resultado = importacao.then(() => 'aceita', () => 'cancelada');
    try {
      await Promise.race([iniciouUpload, resultado.then(() => { throw new Error('A importação terminou antes da pausa no Storage.'); })]);
      const operacao = randomUUID();
      await reiniciarDados(medico, operacao);
      liberar();
      expect(await resultado).toBe('cancelada');
      expect(ok(await db.from('medico_documentos').select('id').eq('user_id', medico))).toHaveLength(0);
      semErro(await db.from('medico_originais_upload').update({ limpar_em: new Date(0).toISOString() }).eq('caminho', caminho));
      await limparOriginaisInterrompidos();
      expect((await db.storage.from('medico-documentos').download(caminho)).error).not.toBeNull();
      await expirar(medico, operacao);
    } finally {
      liberar();
      await resultado;
      vi.unstubAllGlobals();
    }
  }, 60_000);

  it('reprocessa o XLSX de produção já arquivado no Storage, sem baixar de novo do Resend', async () => {
    const userId = await novoMedico();
    const { id } = await entradaDoTeste(userId);
    const hospitalId = randomUUID();
    const bytes = await readFile('tests/fixtures/medico/01_planilha_cirurgias_teste.xlsx');
    const anexo = { id: 'anexo-xlsx-teste', filename: '01_planilha_cirurgias_teste.xlsx', content_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
    semErro(await db.from('medico_hospitais').insert({ id: hospitalId, user_id: userId, nome: 'Hospital Itaipu', email: 'teste@hospital.example.test' }));
    semErro(await db.from('medico_config').insert({ user_id: userId, documentos_auto: true }));
    semErro(await db.from('medico_automacao_config').insert({ user_id: userId, estado: 'ativa' }));
    const reagendar = () => db.from('medico_entradas').update({ processar_em: new Date(0).toISOString() }).eq('id', id);
    const realFetch = globalThis.fetch;
    let consultasExternas = 0;
    let offline = false;
    try {
      vi.stubEnv('RESEND_API_KEY', 'somente-teste');
      vi.stubEnv('AREA_MEDICA_DOCUMENTOS_AUTO', 'false');
      vi.stubEnv('AREA_MEDICA_DOCUMENTOS_PILOTOS', userId);
      vi.stubEnv('AREA_MEDICA_AUTOMACOES_PILOTOS', userId);
      vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.origin === 'http://127.0.0.1:54321') return realFetch(input, init);
        if (offline) throw new Error('O reprocessamento deveria usar só o Storage local.');
        if (url.hostname === 'anexos.example.test') {
          consultasExternas++;
          return Promise.resolve(new Response(Uint8Array.from(bytes)));
        }
        if (url.hostname !== 'api.resend.com' || !url.pathname.includes(`/${id}/`)) throw new Error('Anexo inesperado no teste.');
        consultasExternas++;
        if (url.pathname.endsWith('/attachments')) return Promise.resolve(Response.json({ data: [anexo] }));
        return Promise.resolve(Response.json({ ...anexo, download_url: 'https://anexos.example.test/original' }));
      });
      semErro(await reagendar());
      await processarDocumentosRecebidos();
      const docs = ok(await db.from('medico_documentos').select('caminho').eq('user_id', userId));
      expect(docs).toHaveLength(1);
      const original = ok(await db.storage.from('medico-documentos').download(docs[0]!.caminho));
      expect(Buffer.from(await original.arrayBuffer())).toEqual(bytes);
      await expect(criarPreviaImportacao(userId, { nome: 'renomeado.xlsx', buf: bytes, mime: anexo.content_type }, {
        tipo: 'cirurgias', hospital_id: hospitalId, competencia: '11/2026',
      })).rejects.toThrow('mesmo arquivo já foi recebido');
      expect(consultasExternas).toBe(3);
      expect(ok(await db.from('medico_cirurgias').select('id').eq('user_id', userId))).toHaveLength(0);

      offline = true;
      vi.stubEnv('AREA_MEDICA_DOCUMENTOS_AUTO', 'true');
      semErro(await reagendar());
      await processarDocumentosRecebidos();
      const cirurgias = ok(await db.from('medico_cirurgias').select('registro, valor, hospital_id, competencia')
        .eq('user_id', userId).order('registro'));
      expect(cirurgias.map((c) => [c.registro, Number(c.valor)])).toEqual([
        ['TESTE-001', 2500], ['TESTE-002', 2000], ['TESTE-003', 2500], ['TESTE-004', 1800], ['TESTE-005', 1200],
      ]);
      expect(cirurgias.every((c) => c.hospital_id === hospitalId && c.competencia === '2026-11')).toBe(true);
      expect(consultasExternas).toBe(3);
      expect(ok(await db.from('medico_entradas').select('tratado_em').eq('id', id).single()).tratado_em).toEqual(expect.any(String));
      await processarDocumentosRecebidos();
      expect(ok(await db.from('medico_cirurgias').select('id').eq('user_id', userId))).toHaveLength(5);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  }, 30_000);

  it('concilia os PDFs originais no agendador sem sessão, inclusive entre competências', async () => {
    const usuario = await novoMedico();
    const outro = await novoMedico();
    const hospital = randomUUID();
    const remetente = 'autorizacoes@hospital.example.test';
    const planilha = '01_planilha_cirurgias_teste.xlsx';
    const novembro = '02_demonstrativo_novembro_teste.pdf';
    const dezembro = '03_demonstrativo_complementar_dezembro_teste.pdf';
    const originais = new Map(await Promise.all([planilha, novembro, dezembro].map(async (nome) =>
      [nome, await readFile(`tests/fixtures/medico/${nome}`)] as const)));
    const anexos = new Map<string, { nome: string; mime: string; bytes: Buffer }>();
    const fetchLocal = globalThis.fetch;
    let downloads = 0;
    let apenasStorage = false;
    const dados = (id: string) => db.from('medico_entradas').select('leitura, tratado_em, anexos_guardados').eq('id', id).single();
    const exercitar = async (nome: string, op: { conta?: string; de?: string | null; bytes?: Buffer } = {}) => {
      const conta = op.conta ?? usuario;
      const mime = nome.endsWith('.pdf') ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      const id = randomUUID();
      anexos.set(id, { nome, mime, bytes: op.bytes ?? originais.get(nome)! });
      semErro(await db.from('medico_entradas').insert({
        id, user_id: conta, canal: 'email', origem_id: id, texto: '',
        processar_em: new Date(0).toISOString(), autenticacao_consultada: true,
        remetente_verificado: op.de === undefined ? remetente : op.de,
        anexos_listados: true, anexos_resend: [{ id, filename: nome, content_type: mime }],
      }));
      await executarAutomacoesAgendadas();
      return { id, ...ok(await dados(id)) };
    };
    const cirurgias = async () => ok(await db.from('medico_cirurgias')
      .select('registro, competencia, data, valor, demonstrativo_id').eq('user_id', usuario).order('registro'));
    const demonstrativos = async () => ok(await db.from('medico_demonstrativos')
      .select('referencia, valor_total, pago_em, itens').eq('user_id', usuario).order('referencia'));
    const segundaVia = (data: string, guia = 'TESTE-001', paciente = 'Paciente Teste 01', valor = 'R$ 2.500,00',
      titulo = 'Demonstrativo de honorários autorizados', cnpj?: string) => gerarPdfDeTexto([[
      [770, [42, 'Hospital: Hospital Itaipu']],
      ...(cnpj ? [[758, [42, 'CNPJ do hospital: ' + cnpj]] as [number, [number, string]]] : []),
      [745, [42, 'Referência: 11/2026']],
      [720, [42, titulo]],
      [690, [42, 'Data de atendimento'], [130, 'Identificador'], [210, 'Beneficiário'], [340, 'Descrição'], [510, 'Valor autorizado']],
      [630, [42, data], [130, guia], [210, paciente], [340, 'Artroscopia de joelho'], [510, valor]],
      [580, [340, 'Total geral'], [510, valor]],
    ]]);
    try {
      vi.stubEnv('APP_ENV', 'production');
      vi.stubEnv('AREA_MEDICA_AUTOMACOES', 'true');
      vi.stubEnv('AREA_MEDICA_DOCUMENTOS_AUTO', 'true');
      vi.stubEnv('AREA_MEDICA_DOCUMENTOS_PILOTOS', [usuario, outro].join(','));
      vi.stubEnv('AREA_MEDICA_AUTOMACOES_PILOTOS', [usuario, outro].join(','));
      vi.stubEnv('RESEND_API_KEY', 'somente-teste');
      vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.origin === 'http://127.0.0.1:54321') return fetchLocal(input, init);
        if (apenasStorage) throw new Error('Não deveria consultar o Resend no reprocessamento.');
        const id = url.pathname.split('/').at(-1)!;
        const anexo = anexos.get(id);
        if (!anexo) throw new Error('Anexo inesperado');
        if (url.hostname === 'anexos.example.test') {
          downloads++;
          return Promise.resolve(new Response(Uint8Array.from(anexo.bytes)));
        }
        if (url.hostname !== 'api.resend.com') throw new Error('Host inesperado');
        return Promise.resolve(Response.json({
          id, filename: anexo.nome, content_type: anexo.mime, download_url: `https://anexos.example.test/${id}`,
        }));
      });
      semErro(await db.from('medico_hospitais').insert({ id: hospital, user_id: usuario, nome: 'Hospital Itaipu', email: remetente }));
      semErro(await db.from('medico_config').insert([usuario, outro].map((user_id) => ({ user_id, documentos_auto: true }))));
      semErro(await db.from('medico_automacao_config').insert([usuario, outro].map((user_id) =>
        ({ user_id, estado: 'ativa', proxima_execucao_em: '2099-01-01T00:00:00Z' }))));
      expect((await exercitar(planilha)).tratado_em).toEqual(expect.any(String));
      expect((await cirurgias()).map((c) => [c.registro, Number(c.valor), c.demonstrativo_id])).toEqual([
        ['TESTE-001', 2500, null], ['TESTE-002', 2000, null], ['TESTE-003', 2500, null],
        ['TESTE-004', 1800, null], ['TESTE-005', 1200, null],
      ]);

      vi.stubEnv('AREA_MEDICA_DOCUMENTOS_ESCOPO', 'demonstrativos');
      vi.stubEnv('AREA_MEDICA_DOCUMENTOS_PILOTOS', '');
      const semPilotoDocumental = await exercitar(novembro);
      expect(semPilotoDocumental).toMatchObject({ tratado_em: null, leitura: { motivo: expect.stringContaining('cadastro automático ainda não foi liberado') } });
      vi.stubEnv('AREA_MEDICA_DOCUMENTOS_PILOTOS', [usuario, outro].join(','));
      const nota = await exercitar(novembro, { bytes: gerarPdfDeTexto([[[740, [42, 'Nota Fiscal Eletrônica de Serviços']]]]) });
      expect(nota).toMatchObject({ tratado_em: null, leitura: { tipo: 'nota' } });
      expect(await demonstrativos()).toHaveLength(0);
      const semAutorizacao = await exercitar(novembro, { de: 'outro@hospital.example.test' });
      expect(semAutorizacao).toMatchObject({ tratado_em: null, leitura: { motivo: expect.stringContaining('não está autorizado') } });
      const semAutenticacao = await exercitar(novembro, { de: null });
      expect(semAutenticacao).toMatchObject({ tratado_em: null, leitura: { motivo: expect.stringContaining('não pôde ser autenticada') } });
      const semHospital = await exercitar(novembro, { conta: outro });
      expect(semHospital).toMatchObject({ tratado_em: null, leitura: { motivo: expect.stringContaining('cadastro único') } });
      const duplicado = randomUUID();
      semErro(await db.from('medico_hospitais').update({ cnpj: '11222333000181' }).eq('id', hospital).eq('user_id', usuario));
      const hospitalDivergente = await exercitar(novembro, { bytes: segundaVia('03/11/2026', undefined, undefined, undefined, undefined, '12.345.678/0001-95') });
      expect(hospitalDivergente).toMatchObject({ tratado_em: null, leitura: { motivo: expect.stringContaining('identificação fiscal') } });
      expect(await demonstrativos()).toHaveLength(0);
      semErro(await db.from('medico_hospitais').insert({ id: duplicado, user_id: usuario, nome: 'HOSPITAL ITAIPU', email: remetente, cnpj: '12345678000195' }));
      const hospitalAmbiguo = await exercitar(novembro);
      expect(hospitalAmbiguo).toMatchObject({ tratado_em: null, leitura: { motivo: expect.stringContaining('cadastro único') } });
      semErro(await db.from('medico_hospitais').delete().eq('id', duplicado).eq('user_id', usuario));
      const dataDivergente = await exercitar(novembro, { bytes: segundaVia('04/11/2026') });
      expect(dataDivergente).toMatchObject({ tratado_em: null, leitura: {
        linhas: [{ registro: 'TESTE-001', data: '2026-11-04' }],
        processamento_linhas: [{ linha: 1, situacao: 'correspondencia_ambigua' }],
      } });
      expect(await demonstrativos()).toHaveLength(0);

      vi.stubEnv('AREA_MEDICA_DOCUMENTOS_AUTO', 'false');
      const arquivado = await exercitar(novembro);
      expect(arquivado.tratado_em).toBeNull();
      const docs = ok(await db.from('medico_documentos').select('caminho').eq('user_id', usuario).eq('id', arquivado.anexos_guardados[0].id).single());
      const original = ok(await db.storage.from('medico-documentos').download(docs.caminho));
      expect(Buffer.from(await original.arrayBuffer())).toEqual(originais.get(novembro));
      apenasStorage = true;
      const downloadsAntes = downloads;
      vi.stubEnv('AREA_MEDICA_DOCUMENTOS_AUTO', 'true');
      semErro(await db.from('medico_entradas').update({ processar_em: new Date(0).toISOString() }).eq('id', arquivado.id));
      await executarAutomacoesAgendadas();
      expect(ok(await dados(arquivado.id)).tratado_em).toEqual(expect.any(String));
      expect(downloads).toBe(downloadsAntes);
      apenasStorage = false;
      expect(await demonstrativos()).toMatchObject([{ referencia: '11/2026', valor_total: 7000, pago_em: null }]);
      expect((await cirurgias()).filter((c) => !c.demonstrativo_id).map((c) => c.registro)).toEqual(['TESTE-004', 'TESTE-005']);

      expect(await exercitar(novembro)).toMatchObject({
        tratado_em: expect.any(String), leitura: { duplicado: true },
      });
      const duplicidade = await exercitar(novembro, { bytes: segundaVia('03/11/2026') });
      expect(duplicidade).toMatchObject({ tratado_em: null, leitura: {
        linhas: [{ registro: 'TESTE-001', data: '2026-11-03' }], motivo: expect.stringContaining('já conciliados'),
      } });
      expect(await demonstrativos()).toHaveLength(1);
      expect((await exercitar(dezembro)).tratado_em).toEqual(expect.any(String));
      const autorizacoes = await demonstrativos();
      expect(autorizacoes).toMatchObject([
        { referencia: '11/2026', valor_total: 7000, pago_em: null },
        { referencia: '12/2026', valor_total: 3000, pago_em: null },
      ]);
      expect(autorizacoes.map((d) => d.itens.map((l: { registro: string }) => l.registro)))
        .toEqual([['TESTE-001', 'TESTE-002', 'TESTE-003'], ['TESTE-004', 'TESTE-005']]);
      const finais = await cirurgias();
      expect(finais.map((c) => [c.data, c.competencia, !!c.demonstrativo_id])).toEqual(
        [3, 6, 12, 19, 25].map((dia) => [`2026-11-${String(dia).padStart(2, '0')}`, '2026-11', true]),
      );
      expect(ok(await db.from('medico_demonstrativos').select('id').eq('user_id', outro))).toHaveLength(0);

      const remetenteNovo = 'demonstrativos@hospital.example.test';
      const bloqueada = await exercitar(novembro, { de: remetenteNovo,
        bytes: segundaVia('27/11/2026', 'GUIA-NOVA', 'Pessoa Sintética', 'R$ 700,00') });
      expect(bloqueada.leitura.motivo).toContain('não está autorizado');
      const recebido = '2026-11-29T12:00:00.000Z';
      const arquivadoEm = '2026-12-01T12:00:00.000Z';
      semErro(await db.from('medico_entradas').update({
        recebido_em: recebido, tratado_em: arquivadoEm,
        leitura: { ...bloqueada.leitura, linhas: bloqueada.leitura.linhas.map((l: object) => ({ ...l, hospital_id: null })) },
      }).eq('id', bloqueada.id));
      expect((await carregarEstado(usuario)).revisoes_remetentes?.map((e) => e.id)).toContain(bloqueada.id);
      expect((await carregarEstado(outro)).revisoes_remetentes?.map((e) => e.id)).not.toContain(bloqueada.id);

      const revisarRemetente = (acao: 'autorizar' | 'reprocessar', alteracoes = {}) => db.rpc('revisar_remetente_demonstrativo_medico', {
        p_user_id: usuario, p_entrada_id: bloqueada.id, p_hospital_id: hospital, p_remetente: remetenteNovo, p_acao: acao, ...alteracoes,
      });
      expect(ok(await revisarRemetente('autorizar', { p_user_id: outro }))).toBe(false);
      expect(ok(await revisarRemetente('autorizar', { p_hospital_id: randomUUID() }))).toBe(false);
      expect(ok(await revisarRemetente('autorizar', { p_remetente: remetente }))).toBe(false);
      expect(ok(await revisarRemetente('reprocessar'))).toBe(false);
      expect((await Promise.all([revisarRemetente('autorizar'), revisarRemetente('autorizar')])).map(ok)).toEqual([true, true]);
      expect(ok(await dados(bloqueada.id)).tratado_em).not.toBeNull();
      expect(ok(await db.from('medico_hospitais').select('emails_demonstrativos').eq('id', hospital).single())).toEqual({ emails_demonstrativos: [remetenteNovo] });
      expect((await Promise.all([revisarRemetente('reprocessar'), revisarRemetente('reprocessar')])).map(ok)).toEqual([true, true]);
      apenasStorage = true;
      expect((await Promise.all([processarDocumentoSobDemanda(usuario, bloqueada.id), processarDocumentoSobDemanda(usuario, bloqueada.id)])).filter(Boolean)).toHaveLength(1);
      apenasStorage = false;
      const nova = { id: bloqueada.id, ...ok(await dados(bloqueada.id)) };
      expect(nova.tratado_em).toEqual(expect.any(String));
      const revisada = (await carregarEstado(usuario)).revisoes_remetentes?.find((e) => e.id === nova.id);
      expect(revisada?.revisao_remetente?.map((e) => e.acao)).toEqual(['autorizar', 'reprocessar']);
      expect(new Date(revisada!.recebido_em).toISOString()).toBe(recebido);
      expect(new Date(revisada!.revisao_remetente![1]!.tratado_em_anterior!).toISOString()).toBe(arquivadoEm);
      const conciliado = (await carregarEstado(usuario)).demonstrativos.find((d) => d.entrada_origem_id === nova.id)!;
      vi.stubEnv('AREA_MEDICA_RECEBER_NOTA_CONTADOR', 'true');
      vi.stubEnv('AREA_MEDICA_CONTADOR_A_PARTIR_DE', '2026-11-30T12:00:00.000Z');
      expect(await origemLiberadaParaContador(usuario, conciliado)).toBe(false);
      vi.stubEnv('AREA_MEDICA_RECEBER_NOTA_CONTADOR', 'false');
      const criada = ok(await db.from('medico_cirurgias').select('id, origem, valor, convenio, demonstrativo_id, proveniencia_importacao')
        .eq('user_id', usuario).eq('registro', 'GUIA-NOVA').single());
      expect(criada).toMatchObject({ origem: 'demonstrativo', valor: null, demonstrativo_id: expect.any(String),
        proveniencia_importacao: [{ entrada_id: nova.id, linha: 1, origem: 'demonstrativo' }] });

      const workbook = new ExcelJS.Workbook();
      workbook.addWorksheet('Cirurgias realizadas').addRows([
        ['Data', 'Paciente', 'Procedimento', 'Guia', 'Convênio', 'Valor previsto', 'Horário', 'Código TUSS'],
        ['27/11/2026', 'Pessoa Sintética', 'Artroscopia de joelho', 'GUIA-NOVA', 'Convênio Sintético', 1000, '09:10', '31234567'],
      ]);
      const arquivo = { nome: 'complemento.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buf: Buffer.from(await workbook.xlsx.writeBuffer()) };
      const previa = await criarPreviaImportacao(usuario, arquivo, { tipo: 'cirurgias', hospital_id: hospital, competencia: '11/2026' });
      expect(previa.linhas[0]?.situacao).toBe('complementar');
      await confirmarImportacao(usuario, previa.id);
      await expect(confirmarImportacao(usuario, previa.id)).rejects.toThrow(/já concluída/);
      const complementada = ok(await db.from('medico_cirurgias').select('id, valor, convenio, hora, tuss, demonstrativo_id, proveniencia_importacao')
        .eq('user_id', usuario).eq('registro', 'GUIA-NOVA').single());
      expect(complementada).toMatchObject({ id: criada.id, valor: 1000, convenio: 'Convênio Sintético', hora: '09:10', tuss: '31234567',
        demonstrativo_id: criada.demonstrativo_id, proveniencia_importacao: [expect.any(Object),
          { entrada_id: previa.id, origem: 'upload', campos: expect.arrayContaining(['valor', 'convenio']) }] });
      expect(ok(await db.from('medico_demonstrativos').select('valor_total, entrada_origem_id').eq('id', criada.demonstrativo_id).single()))
        .toMatchObject({ valor_total: 700, entrada_origem_id: nova.id });

      const equivalente = await exercitar('segunda-via.pdf', { bytes: segundaVia('27/11/2026', 'GUIA-NOVA', 'Pessoa Sintética', 'R$ 700,00', 'Honorários autorizados para faturamento') });
      expect(equivalente.leitura).toMatchObject({ duplicado: true });
      const corrigida = await exercitar('corrigido.pdf', { bytes: segundaVia('27/11/2026', 'GUIA-NOVA', 'Pessoa Sintética', 'R$ 800,00') });
      expect(corrigida).toMatchObject({ tratado_em: null, leitura: { processamento_linhas: [{ linha: 1, situacao: 'ja_conciliada' }] } });
      expect(ok(await db.from('medico_demonstrativos').select('valor_total').eq('id', criada.demonstrativo_id).single()).valor_total).toBe(700);

      const [aguardando] = await criarCirurgias(usuario, [CirurgiaSchema.parse({
        hospital_id: hospital, data: '2026-11-28', paciente: 'Pessoa Aguardando', procedimento: 'Artroscopia de joelho',
        registro: 'AGUARDA', confirmar: true,
      })]);
      const lote = new ExcelJS.Workbook();
      lote.addWorksheet('Honorários autorizados').addRows([
        ['Hospital', 'Hospital Itaipu'],
        ['Competência', '11/2026'],
        ['Data', 'Paciente', 'Procedimento', 'Guia', 'Valor autorizado'],
        ['28/11/2026', 'Pessoa Aguardando', 'Artroscopia de joelho', 'AGUARDA', 200],
        ['29/11/2026', 'Pessoa Sem Cadastro', 'Artroscopia de joelho', 'NOVA-PARCIAL', 300],
        ['30/11/2026', 'Pessoa Sem Procedimento', '', 'INCOMPLETA', 400],
      ]);
      const parcial = await exercitar('parcial.xlsx', { bytes: Buffer.from(await lote.xlsx.writeBuffer()) });
      expect(parcial).toMatchObject({ tratado_em: null, leitura: {
        demonstrativo_aplicado: expect.any(String),
        processamento_linhas: [{ linha: 1, situacao: 'aguarda_realizacao' },
          { linha: 2, situacao: 'conciliada' }, { linha: 3, situacao: 'informacoes_insuficientes' }],
      } });
      const idParcial = parcial.leitura.demonstrativo_aplicado;
      const notaParcial = () => db.from('medico_demonstrativos').select('valor_total, conferencia_documental, itens').eq('id', idParcial).single();
      expect(ok(await notaParcial())).toMatchObject({ valor_total: 300, conferencia_documental: true, itens: [{ valor: 300 }] });
      expect((await db.from('medico_demonstrativos').update({ nota_pedida_em: hojeEmBrasilia() }).eq('id', idParcial)).error)
        .toMatchObject({ message: 'demonstrativo_em_conferencia' });
      await atualizarCirurgia(usuario, aguardando!.id, { acao: 'confirmar' });
      await executarAutomacoesAgendadas();
      expect(ok(await notaParcial())).toMatchObject({ valor_total: 500, conferencia_documental: true,
        itens: [{ valor: 200 }, { valor: 300 }] });
      expect(ok(await db.from('medico_cirurgias').select('id').eq('user_id', usuario).eq('registro', 'NOVA-PARCIAL'))).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  }, 30_000);

  it('reconcilia demonstrativo antigo sem alterar valores e impede envio duplo entre cobrança manual e automática', async () => {
    const medico = await novoMedico();
    try {
      vi.stubEnv('AREA_MEDICA_AUTOMACOES_PILOTOS', medico);
      vi.stubEnv('AREA_MEDICA_SOLICITAR_DEMONSTRATIVO_AUTO', 'true');
      vi.stubEnv('RESEND_INBOUND_DOMAIN', 'ficticio.example.test');
      vi.stubEnv('SMTP_HOST', 'captura.example.test');
      vi.stubEnv('SMTP_USER', 'smtp@example.test');
      vi.stubEnv('SMTP_PASSWORD', 'somente-teste');
      vi.stubEnv('EMAIL_FROM', 'smtp@example.test');
      const hoje = hojeEmBrasilia();
      const hospital = ok(await db.from('medico_hospitais').insert({ user_id: medico, nome: 'Hospital Sintético',
        email: 'hospital@example.test', cobrar_auto: true }).select('id').single()).id;
      semErro(await db.from('medico_automacao_config').insert({ user_id: medico, estado: 'ativa' }));
      const base = { hospital_id: hospital, data: '2025-03-10', procedimento: 'Procedimento Exemplo' };
      const item = { ...base, paciente: 'Pessoa Retroativa', registro: 'RETRO', convenio: '', valor: 700 };
      const demo = await criarDemonstrativo(medico, { hospital_id: hospital, referencia: '2025-03', recebido_em: hoje,
        valor_total: 700, itens: [item], criar_faltantes: false });
      const [retro, emRevisao, livre] = await criarCirurgias(medico, [
        CirurgiaSchema.parse({ ...base, paciente: item.paciente, registro: item.registro, valor: 900 }),
        CirurgiaSchema.parse({ ...base, paciente: 'Pessoa Em Revisão', registro: 'REV' }),
        CirurgiaSchema.parse({ ...base, paciente: 'Pessoa Sem Documento', registro: 'LIVRE' }),
      ]);
      expect(ok(await db.from('medico_cirurgias').select('demonstrativo_id, valor').eq('id', retro!.id).single()))
        .toMatchObject({ demonstrativo_id: demo.id, valor: 900 });
      expect(ok(await db.from('medico_demonstrativos').select('valor_total, itens').eq('id', demo.id).single()))
        .toMatchObject({ valor_total: 700, itens: [{ cirurgia_id: retro!.id, valor: 700 }] });

      const entrada = ok(await db.from('medico_entradas').insert({ user_id: medico, canal: 'email',
        origem_id: randomUUID(), texto: '', remetente_verificado: 'hospital@example.test', autenticacao_consultada: true,
        leitura: { tipo: 'autorizacao', linhas: [{ ...base, paciente: emRevisao!.paciente, registro: 'REV' }] },
      }).select('id').single());
      let enviosConcorrentes: number | undefined;
      estado.antesDeAceitarSmtp = async () => {
        estado.antesDeAceitarSmtp = undefined;
        enviosConcorrentes = (await executarFluxoEmail(medico, await carregarEstado(medico), hoje)).demonstrativos;
      };
      await enviarCobrancaHospitalManual(medico, hospital, undefined);
      expect(enviosConcorrentes).toBe(0);
      expect(await executarFluxoEmail(medico, await carregarEstado(medico), hoje)).toMatchObject({ demonstrativos: 0 });
      expect(estado.emails).toHaveLength(1);
      expect(ok(await db.from('medico_outbox').select('rodada, status, cirurgias_cobranca, cobranca_manual, suspensa_em')
        .eq('user_id', medico).single()))
        .toMatchObject({ rodada: 1, status: 'enviado', cirurgias_cobranca: [livre!.id], cobranca_manual: true,
          suspensa_em: expect.any(String) });
      await marcarEntradasTratadas(medico, [entrada.id]);
      expect(ok(await db.rpc('cirurgias_com_demonstrativo_em_conferencia', { p_user_id: medico, p_cirurgias: [emRevisao!.id] }))).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  }, 30_000);

  it('recupera um upload interrompido com o mesmo conteúdo antes de registrar o original', async () => {
    const userId = await novoMedico();
    const { id, lease } = await entradaDoTeste(userId);
    const arquivo = { nome: 'original.xlsx', mime: 'application/octet-stream', buf: Buffer.from('original de teste') };
    const doc = { id: randomUUID(), nome: arquivo.nome, tipo: 'desconhecido' as const };
    const sha = createHash('sha256').update(arquivo.buf).digest('hex');
    const path = ok(await db.rpc('reservar_original_medico', {
      p_user_id: userId, p_entrada_id: id, p_lease: lease, p_id: doc.id, p_sha256: sha,
    }));
    ok(await db.storage.from('medico-documentos').upload(path, arquivo.buf));
    expect(ok(await db.from('medico_documentos').select('id').eq('id', doc.id))).toHaveLength(0);
    const novaLease = new Date(Date.parse(lease) + 10_000).toISOString();
    semErro(await db.from('medico_entradas').update({ processar_em: novaLease }).eq('id', id));
    await expect(retomarOriginalRecebido(userId, id, novaLease, doc, arquivo.mime)).resolves.toEqual(arquivo);
    const salvo = ok(await db.from('medico_documentos').select('caminho').eq('id', doc.id).single());
    expect(salvo.caminho).toBe(path);
    expect((await db.from('medico_originais_upload').select('estado').eq('caminho', path).single()).data?.estado).toBe('gravado');
  }, 30_000);

  it('cancela o upload no reset e limpa um objeto que chegou depois da reinicialização', async () => {
    const userId = await novoMedico();
    const { id, lease } = await entradaDoTeste(userId);
    const doc = randomUUID();
    const bytes = Buffer.from('arquivo sintético anterior à reinicialização');
    const sha = createHash('sha256').update(bytes).digest('hex');
    const reserva = { p_user_id: userId, p_entrada_id: id, p_lease: lease, p_id: doc, p_sha256: sha };
    const path = ok(await db.rpc('reservar_original_medico', reserva));
    await reiniciarDados(userId, randomUUID());
    expect((await db.rpc('reservar_original_medico', reserva)).data).toBeNull();
    ok(await db.storage.from('medico-documentos').upload(path, bytes));
    const registrar = await db.rpc('registrar_original_medico', {
      p_user_id: userId, p_entrada_id: id, p_lease: lease, p_anexo: { id: doc, nome: 'original.xlsx' },
      p_caminho: path, p_tamanho: bytes.length, p_mime: 'application/octet-stream',
    });
    semErro(registrar);
    expect(registrar.data).toBe(false);
    semErro(await db.from('medico_originais_upload').update({ limpar_em: new Date(0).toISOString() }).eq('caminho', path));
    await limparOriginaisInterrompidos();
    expect((await db.storage.from('medico-documentos').download(path)).error).not.toBeNull();
    const nova = await entradaDoTeste(userId);
    const reenvio = await db.rpc('reservar_original_medico', {
      ...reserva, p_entrada_id: nova.id, p_lease: nova.lease, p_id: randomUUID(),
    });
    expect(reenvio.error?.message).toBe('original_descartado_em_reset');
  }, 45_000);

  it('serializa cadastro manual e automático em chamadas PostgREST concorrentes', async () => {
    const userId = await novoMedico();
    const hospitalId = randomUUID();
    semErro(await db.from('medico_hospitais').insert({ id: hospitalId, user_id: userId, nome: 'Itaipu sintético', email: 'teste@hospital.example.test' }));
    semErro(await db.from('medico_config').insert({ user_id: userId, documentos_auto: true }));
    semErro(await db.from('medico_automacao_config').insert({ user_id: userId, estado: 'ativa' }));
    const { id, lease } = await entradaDoTeste(userId);
    const linha = { hospital_id: hospitalId, paciente: 'Pessoa Exemplo', procedimento: 'Ato de teste', registro: 'GUIA-1', data: '2025-08-02', valor: 900 };
    const [manual, automatico] = await Promise.all([
      db.rpc('cadastrar_cirurgias_medicas', { p_user_id: userId, p_linhas: [linha] }),
      db.rpc('aplicar_documento_medico', {
        p_user_id: userId, p_entrada_id: id, p_lease: lease, p_leitura: { tipo: 'cirurgias' },
        p_linhas: [{ ...linha, previsto: linha.valor }],
      }),
    ]);
    semErro(automatico);
    expect(automatico.data).toBe(true);
    expect([null, 'cirurgia_em_conferencia']).toContain(manual.error?.message ?? null);
    expect(ok(await db.from('medico_cirurgias').select('id').eq('user_id', userId))).toHaveLength(1);
  }, 30_000);

  it('exporta e recupera um ZIP íntegro, preserva outro médico e expira todos os objetos', async () => {
    const [medico, outro] = await Promise.all([novoMedico(), novoMedico()]);
    const op = randomUUID();
    const original = Buffer.from('%PDF-1.7 teste');
    const doc = await documento(medico, original);
    const vizinho = await documento(outro, Buffer.from('outro médico'));
    semErro(await db.from('medico_config').insert({
      user_id: medico, documentos_auto: true, encaminhadores_documentos: ['medico@gmail.com'], grupo_jid: 'grupo-de-teste',
    }));
      semErro(
      await db.from('medico_entradas').insert(
        Array.from({ length: 105 }, (_, i) => ({
          user_id: medico,
          canal: 'email',
          origem_id: String(i),
          texto: 'entrada',
        })),
      ),
    );
    async function verificarZip(origem: AsyncIterable<Buffer>) {
      const partes: Buffer[] = [];
      for await (const parte of origem) partes.push(parte);
      const zip = await JSZip.loadAsync(Buffer.concat(partes), { checkCRC32: true });
      expect(await zip.file(`documentos/${doc.id}-teste.pdf`)?.async('nodebuffer')).toEqual(
        original,
      );
      expect(zip.file(`documentos/${vizinho.id}-teste.pdf`)).toBeNull();
      expect(
        JSON.parse((await zip.file('registros/medico_entradas.json')?.async('string'))!),
      ).toHaveLength(105);
    }
    await verificarZip(criarPacoteDeDados(medico));
    await expect(reiniciarDados(medico, op)).resolves.toMatchObject({
      contagens: { documentos: 1, entradas: 105 },
    });
    await verificarZip(recuperarPacoteDeDados(medico, op));
    expect(ok(await db.from('medico_config').select('documentos_auto, encaminhadores_documentos, grupo_jid').eq('user_id', medico).single()))
      .toEqual({ documentos_auto: true, encaminhadores_documentos: ['medico@gmail.com'], grupo_jid: 'grupo-de-teste' });
    await expect(recuperarPacoteDeDados(outro, op).next()).rejects.toThrow('backup_indisponivel');
    expect(
      ok(await db.storage.from('medico-documentos').download(vizinho.caminho)).size,
    ).toBeGreaterThan(0);
    await expirar(medico, op);
  }, 60_000);

  it('mantém os originais se o upload da segunda parte falha e limpa o backup parcial', async () => {
    const medico = await novoMedico();
    const op = randomUUID();
    for (let i = 0; i < 3; i++) await documento(medico, Buffer.alloc(17 * 1024 * 1024, i));
    estado.falharSegundaParte = true;
    await expect(reiniciarDados(medico, op)).rejects.toThrow('upload_backup_falhou');
    const dados = ok(await db.from('medico_documentos').select('id').eq('user_id', medico));
    expect(dados).toHaveLength(3);
    const operacao = ok(await db.from('medico_reinicializacoes').select('*').eq('id', op).single());
    expect(operacao).toMatchObject({ status: 'falhou', backup_verificado_em: null });
    expect((await objetos(medico, op)).map((objeto) => objeto.name)).toEqual([
      expect.stringMatching(/-parte-1\.bin$/),
    ]);
    await expirar(medico, op);
  }, 90_000);

  it('recusa exclusão sem verificação e reserva o mesmo id para apenas um trabalhador', async () => {
    const medico = await novoMedico();
    const op = randomUUID();
    const doc = await documento(medico, Buffer.from('arquivo protegido'));
    const ids = { p_user_id: medico, p_operacao_id: op };
    ok(await db.rpc('iniciar_reinicializacao_area_medica', ids));
    const concorrentes = await Promise.all(
      [randomUUID(), randomUUID()].map(async (token) => {
        const args = { ...ids, p_lease_token: token };
        const resultado = await db.rpc('reservar_reinicializacao_area_medica', args);
        expect(resultado.error).toBeNull();
        return resultado.data ? args : null;
      }),
    );
    const [dono] = concorrentes.filter((item) => item !== null);
    expect(concorrentes.filter(Boolean)).toHaveLength(1);
    const exclusao = await db.rpc('reiniciar_dados_area_medica', dono!);
    expect(exclusao.error?.message).toBe('backup_nao_concluido');
    expect(ok(await db.from('medico_documentos').select('id').eq('id', doc.id).single()).id).toBe(
      doc.id,
    );
    const falha = await db.rpc('falhar_reinicializacao_area_medica', {
      ...dono,
      p_erro_codigo: 'teste',
    });
    expect(falha.error).toBeNull();
  }, 30_000);

  it('verifica mais de 256 MiB no Storage e retoma uma limpeza interrompida', async () => {
    const medico = await novoMedico();
    const op = randomUUID();
    const bytes = Buffer.alloc(19 * 1024 * 1024, 17);
    for (let i = 0; i < 14; i++) await documento(medico, bytes);
    estado.falharLimpeza = true;
    await expect(reiniciarDados(medico, op)).rejects.toThrow('limpeza_storage_falhou');
    const objetosGravados = await objetos(medico, op);
    const partes = objetosGravados.filter((objeto) => objeto.name.endsWith('.bin'));
    expect(partes).toHaveLength(7);
    expect(partes.every((parte) => Number(parte.metadata?.size) <= LIMITE_PARTE)).toBe(true);
    const operacao = ok(
      await db
        .from('medico_reinicializacoes')
        .select('status, backup_verificado_em')
        .eq('id', op)
        .single(),
    );
    expect(operacao).toMatchObject({
      status: 'limpando_arquivos',
      backup_verificado_em: expect.any(String),
    });
    estado.falharLimpeza = false;
    await expect(reiniciarDados(medico, op)).resolves.toMatchObject({
      contagens: { documentos: 14 },
    });
    let recuperados = 0;
    for await (const parte of recuperarPacoteDeDados(medico, op)) recuperados += parte.length;
    expect(recuperados).toBeGreaterThan(256 * 1024 * 1024);
    await expirar(medico, op);
  }, 180_000);
});
