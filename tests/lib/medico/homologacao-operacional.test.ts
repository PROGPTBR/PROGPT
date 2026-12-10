import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { verificarAmbiente, relatorio } = createRequire(import.meta.url)('../../../scripts/conferir-homologacao-medica.cjs');
const piloto = '0b545ae8-9fec-4f02-9ab4-dccf595566b4';
const fila = 'f7242d2c-4884-4944-8d87-e408a3d3c540';
const destinatario = 'contador@medico.example.test';
const env = {
  APP_ENV: 'production', APP_URL: 'https://hml-medico.2bsupply.ia.br', NEXT_PUBLIC_APP_URL: 'https://hml-medico.2bsupply.ia.br',
  NEXT_PUBLIC_SUPABASE_URL: 'https://gghkicxxauppbyrxjhpx.supabase.co', AREA_MEDICA_AUTOMACOES_PILOTOS: piloto,
  AREA_MEDICA_BTG: 'false', AREA_MEDICA_AVISOS: 'false', SMTP_HOST: 'mailpit', SMTP_PORT: '1025',
  RESEND_INBOUND_DOMAIN: 'medico.example.test',
  SMTP_USER: 'captura@medico.example.test', SMTP_PASSWORD: 'ficticio', EMAIL_FROM: '2BSUPPLY Homologação <captura@medico.example.test>',
  NODE_EXTRA_CA_CERTS: '/etc/2bsupply/mailpit-ca.pem', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_ficticio',
};

afterEach(() => vi.unstubAllGlobals());

describe('conferência operacional de homologação', () => {
  it.each([
    { NEXT_PUBLIC_SUPABASE_URL: 'https://yxpxibmqdazyhpyohwqa.supabase.co' },
    { SMTP_HOST: 'smtp.example.invalid' },
    { AREA_MEDICA_BTG: 'true' },
    { AREA_MEDICA_AUTOMACOES_PILOTOS: `${piloto},${fila}` },
  ])('recusa configuração incompatível antes de consultar: %j', async (mudanca) => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(relatorio(piloto, { ...env, ...mudanca })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('recusa destinatário real antes de consultar a captura', async () => {
    const fetch = vi.fn(async (url: string) => {
      if (url.includes('/auth/')) return Response.json({ id: piloto });
      if (url.includes('medico_config?')) return Response.json([{ contador_email: 'fora-da-lista@example.localdomain' }]);
      return Response.json([]);
    });
    vi.stubGlobal('fetch', fetch);
    await expect(relatorio(piloto, env)).rejects.toThrow('destinatário');
    expect(fetch.mock.calls.some(([url]) => url.includes('mailpit:8025'))).toBe(false);
  });

  it('correlaciona a captura pelo Message-ID e confere o anexo por SHA-256', async () => {
    const conteudo = '<NFSe/>';
    const messageId = `${fila}@2bsupply.ia.br`;
    const To = [{ Address: destinatario }];
    const fetch = vi.fn(async (url: string) => {
      if (url.includes('/auth/')) return Response.json({ id: piloto });
      if (url.includes('medico_config?')) return Response.json([{ contador_email: destinatario }]);
      if (url.includes('medico_outbox?')) return Response.json([{ id: fila, status: 'enviado', enviado_em: '2026-12-09T10:00:00Z' }]);
      if (url.includes('/messages?')) return Response.json({ total: 1, messages: [{ To, ID: fila, MessageID: messageId, Subject: 'Nota fictícia' }] });
      if (url.endsWith('/headers')) return Response.json({ 'In-Reply-To': ['<pedido@example.test>'] });
      if (url.endsWith('/part/1.2')) return new Response(conteudo);
      if (url.includes('/message/')) return Response.json({
        To, ReplyTo: [{ Address: 'medico-0b545ae89fec4f029ab4dccf595566b4@medico.example.test' }],
        Attachments: [{ PartID: '1.2', FileName: 'nota.xml', ContentType: 'application/xml', Size: conteudo.length }],
      });
      return Response.json([]);
    });
    vi.stubGlobal('fetch', fetch);
    expect(verificarAmbiente(env, piloto)).toEqual({ apikey: 'sb_secret_ficticio' });
    const saida = await relatorio(piloto, env);
    expect(JSON.stringify(saida)).not.toContain('sb_secret_ficticio');
    expect(saida.capturadas).toMatchObject([{
      destinatarios: [destinatario], message_id: messageId, reply_to: ['medico-0b545ae89fec4f029ab4dccf595566b4@medico.example.test'],
      em_resposta_a: ['<pedido@example.test>'],
      anexos: [{ nome: 'nota.xml', sha256: createHash('sha256').update(conteudo).digest('hex') }],
    }]);
    expect(saida.evidencias).toEqual({ sem_captura: [], capturas_duplicadas: [], rodadas_duplicadas: [], enviados_sem_horario: [], reply_to_divergente: [] });
  });
});
