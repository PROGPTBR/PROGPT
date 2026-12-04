import { createClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { executarAutomacao } from '@/lib/medico/automacao';
import { estadoDeExemplo } from '@/lib/medico/exemplo';

const request = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock('@/lib/db/supabase', async () => {
  const { createClient: client } = await vi.importActual<typeof import('@supabase/supabase-js')>('@supabase/supabase-js');
  const db: ReturnType<typeof createClient> = client('https://db.exemplo.test', 'chave-ficticia', {
    global: { fetch: request },
  });
  return { getServerSupabase: () => db };
});
vi.mock('@/lib/medico/integracoes', () => ({
  integracoesDe: async () => ({ email_entrada: null, email_envio: false, whatsapp: false, super_admin: false, btg: false }),
}));
vi.mock('@/lib/medico/service', () => ({ carregarEstado: vi.fn() }));
import { carregarEstado } from '@/lib/medico/service';

const medico = '12345678-1111-4111-8111-123456789abc';
const execucao = '12345678-2222-4222-8222-123456789abc';

beforeEach(() => {
  request.mockReset();
  const base = estadoDeExemplo('2026-12-03');
  base.hospitais = base.hospitais.map((h) => ({ ...h, exemplo: false }));
  vi.mocked(carregarEstado).mockResolvedValue(base);
});

function transporte(falharAtividades = false) {
  request.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const prefer = new Headers(init?.headers).get('Prefer');
    if (url.pathname.endsWith('/medico_automacao_config') && prefer?.includes('return=representation')) {
      return Response.json([{ user_id: medico, geracao: 7 }]);
    }
    if (url.pathname.endsWith('/medico_automacao_execucoes') && init?.method === 'POST') {
      return Response.json({ id: execucao });
    }
    if (falharAtividades && url.pathname.endsWith('/medico_automacao_atividades') && url.searchParams.has('columns')) {
      return Response.json({ code: '23502', message: 'falha fictícia' }, { status: 400 });
    }
    return new Response(null, { status: 204 });
  });
}

describe('persistência das atividades da automação', () => {
  it('omite id tanto do JSON como de columns e usa missing=default no lote', async () => {
    transporte();
    await expect(executarAutomacao(medico, 'manual')).resolves.toBe('executada');

    const [input, init] = request.mock.calls.find(([url]) => String(url).includes('/medico_automacao_atividades'))!;
    expect(new URL(String(input)).searchParams.get('columns')?.split(',')).not.toContain('"id"');
    expect(new Headers(init?.headers).get('Prefer')).toContain('missing=default');
    const linhas = JSON.parse(String(init?.body)) as Record<string, unknown>[];
    expect(linhas.length).toBeGreaterThan(1);
    for (const linha of linhas) {
      expect(linha).not.toHaveProperty('id');
      expect(linha).toMatchObject({ user_id: medico, execucao_id: execucao, geracao: 7 });
    }
  });

  it('registra a falha separadamente, omitindo o id também no insert individual', async () => {
    transporte(true);
    await expect(executarAutomacao(medico, 'manual')).rejects.toThrow('atividades falharam');
    const inserts = request.mock.calls.filter(([url]) => String(url).includes('/medico_automacao_atividades'));
    expect(inserts).toHaveLength(2);
    const falha = JSON.parse(String(inserts[1]?.[1]?.body));
    expect(falha).toMatchObject({
      user_id: medico,
      execucao_id: execucao,
      status: 'erro',
      geracao: 7,
    });
    expect(falha).not.toHaveProperty('id');
  });
});
