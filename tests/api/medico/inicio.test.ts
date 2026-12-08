import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/medico/inicio/route';
import { consultarDocumentosDoInicio } from '@/lib/medico/documentos-inicio';
import { medicoOuErro } from '@/lib/medico/acesso-servidor';
import { carregarEstado, salvarConfig } from '@/lib/medico/service';
import { CONFIG_VAZIA } from '@/lib/medico/types';
import { CNPJ_INVALIDO_SINTETICO, CNPJ_NUMERICO_SINTETICO_FORMATADO } from '../../fixtures/medico/cnpj-sintetico';

vi.mock('@/lib/medico/acesso-servidor', () => ({ medicoOuErro: vi.fn() }));
vi.mock('@/lib/medico/documentos-inicio', () => ({ consultarDocumentosDoInicio: vi.fn() }));
vi.mock('@/lib/medico/service', () => ({ carregarEstado: vi.fn(), salvarConfig: vi.fn() }));

const dono = 'medico-autorizado';
const post = (corpo: object) => POST(new Request('https://example.invalid/api/medico/inicio', {
  method: 'POST', body: JSON.stringify(corpo),
}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(medicoOuErro).mockResolvedValue({ id: dono });
  vi.mocked(salvarConfig).mockResolvedValue(true);
  vi.mocked(carregarEstado).mockResolvedValue({
    config: { ...CONFIG_VAZIA, empresa_nome: 'Empresa fictícia', empresa_cnpj: CNPJ_NUMERICO_SINTETICO_FORMATADO, contador_email: 'contador@example.invalid' },
    hospitais: [{ id: 'h1', nome: 'Hospital fictício', email: 'hospital@example.invalid', prazo_pagamento_dias: 30, exemplo: false }],
    documentos: [], cirurgias: [], demonstrativos: [], entradas: [], conta: null, movimentos: [], indicacoes: [],
  });
});

describe('validação documental no servidor', () => {
  it.each(['avancar_documentos', 'concluir', 'pular'])('bloqueia %s com documentos pendentes sem confirmação', async (acao) => {
    vi.mocked(consultarDocumentosDoInicio).mockResolvedValue({ total: 2, pendentes: ['doc1', 'doc2'] });
    const resposta = await post({ acao, userId: 'outro-medico', pendentes: [] });
    expect(resposta.status).toBe(409);
    expect(await resposta.json()).toMatchObject({ error: 'documents_pending', pendentes: 2 });
    expect(consultarDocumentosDoInicio).toHaveBeenCalledWith(dono);
    expect(salvarConfig).not.toHaveBeenCalled();
  });

  it('só aceita adiamento explícito e mantém o cadastro como pulado enquanto houver arquivos pendentes', async () => {
    vi.mocked(consultarDocumentosDoInicio).mockResolvedValue({ total: 1, pendentes: ['doc1'] });
    expect((await post({ acao: 'avancar_documentos', confirmarDocumentosDepois: 'true' })).status).toBe(400);
    expect((await post({ acao: 'avancar_documentos', confirmarDocumentosDepois: true })).status).toBe(200);
    expect(salvarConfig).not.toHaveBeenCalled();
    expect((await post({ acao: 'concluir', confirmarDocumentosDepois: true })).status).toBe(200);
    expect(salvarConfig).toHaveBeenCalledWith(dono, expect.objectContaining({ inicio_status: 'pulado' }));
  });

  it.each([0, 2])('conclui o cadastro sem banco com %s arquivos e nenhuma pendência', async (total) => {
    vi.mocked(consultarDocumentosDoInicio).mockResolvedValue({ total, pendentes: [] });
    expect((await post({ acao: 'avancar_documentos' })).status).toBe(200);
    expect((await post({ acao: 'concluir' })).status).toBe(200);
    expect(salvarConfig).toHaveBeenCalledWith(dono, expect.objectContaining({ inicio_status: 'respondido' }));
  });

  it('libera o cadastro com pendência fiscal e conserva o CNPJ legado', async () => {
    vi.mocked(consultarDocumentosDoInicio).mockResolvedValue({ total: 0, pendentes: [] });
    const estado = await carregarEstado(dono);
    vi.mocked(carregarEstado).mockResolvedValue({ ...estado, config: { ...estado.config, empresa_cnpj: CNPJ_INVALIDO_SINTETICO } });
    const incompleto = await post({ acao: 'concluir' });
    expect(incompleto.status).toBe(409);
    expect(await incompleto.json()).toMatchObject({ faltam: [expect.objectContaining({ id: 'empresa' })] });
    expect((await post({ acao: 'pular' })).status).toBe(200);
    expect(salvarConfig).toHaveBeenCalledWith(dono, { inicio_status: 'pulado', inicio_em: expect.any(String) });
  });

  it('falha de forma segura se o status documental não está disponível', async () => {
    vi.mocked(consultarDocumentosDoInicio).mockRejectedValue(new Error('detalhe interno'));
    expect((await GET()).status).toBe(503);
    expect((await post({ acao: 'pular', confirmarDocumentosDepois: true })).status).toBe(503);
    expect(salvarConfig).not.toHaveBeenCalled();
  });

  it('protege o resumo com a sessão e responde sem cache', async () => {
    vi.mocked(medicoOuErro).mockResolvedValueOnce(NextResponse.json({}, { status: 401 }));
    expect((await GET()).status).toBe(401);
    expect(consultarDocumentosDoInicio).not.toHaveBeenCalled();
    vi.mocked(consultarDocumentosDoInicio).mockResolvedValue({ total: 1, pendentes: ['doc1'] });
    const resumo = await GET();
    expect(resumo.headers.get('cache-control')).toContain('no-store');
    expect(await resumo.json()).toEqual({ total: 1, pendentes: ['doc1'] });
  });
});
