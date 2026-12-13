import { NextResponse } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ acesso: vi.fn(), carregar: vi.fn(), email: vi.fn() }));
vi.mock('@/lib/medico/acesso-servidor', () => ({ medicoOuErro: mocks.acesso }));
vi.mock('@/lib/medico/service', () => ({ carregarEstado: mocks.carregar, RegraMedica: Error }));
vi.mock('@/lib/email/client', () => ({ sendEmail: mocks.email }));
vi.mock('@/lib/medico/integracoes', () => ({ aliasDoMedico: vi.fn() }));
vi.mock('@/lib/medico/documentos', () => ({ notaGuardada: vi.fn() }));

import { GET, POST } from '@/app/api/medico/whatsapp/route';
import { POST as webhook } from '@/app/api/medico/whatsapp/webhook/route';
import { enviarMensagem, type TipoDeEnvio } from '@/lib/medico/envio';
import { whatsappConfigurado } from '@/lib/medico/evolution';

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

it.each(['cobranca_paciente', 'envio_nota', 'pedido_nota', 'cobranca_hospital'] as TipoDeEnvio[])(
  'bloqueia solicitação por WhatsApp antes de ler ou enviar dados em %s',
  async (tipo) => {
    await expect(enviarMensagem('conta-teste', { tipo, canal: 'whatsapp', id: 'teste' }, '2026-12-13')).rejects.toThrow('apenas por e-mail');
    expect(mocks.carregar).not.toHaveBeenCalled();
    expect(mocks.email).not.toHaveBeenCalled();
  },
);

it('respeita a sessão e rejeita conexão legada mesmo com variáveis da Evolution preenchidas', async () => {
  vi.stubEnv('EVOLUTION_API_URL', 'https://evolution.example.test');
  vi.stubEnv('EVOLUTION_API_KEY', 'ficticia');
  expect(whatsappConfigurado()).toBe(false);
  mocks.acesso.mockResolvedValueOnce(NextResponse.json({}, { status: 401 })).mockResolvedValue({ id: 'conta-teste' });
  expect((await GET()).status).toBe(401);
  expect(await (await GET()).json()).toMatchObject({ configurado: false, grupos: [] });
  expect((await POST()).status).toBe(503);
  expect(await (await webhook()).json()).toEqual({ ok: true, ignored: true });
});
