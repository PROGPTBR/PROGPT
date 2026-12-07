import { configuredAppUrl } from '@/lib/app-url';
import { inboundDomain } from '@/lib/email/inbound';

import { btgConfigurado, redirectUri } from './btg';

// O que falta ligar no servidor para o e-mail de entrada e o BTG da Área
// Médica. Alimenta o passo a passo do Super Admin: cada passo mostra se já
// está feito. Nunca devolve o valor de um segredo, só se ele existe.

const tem = (nome: string) => !!process.env[nome]?.trim();

export type ConfiguracaoAreaMedica = {
  email: { dominio: string | null; chave: boolean; segredo: boolean; webhook_url: string };
  btg: { habilitado: boolean; client_id: boolean; client_secret: boolean; webhook_secret: boolean; redirect_uri: string; webhook_url: string };
};

export function estadoDaConfiguracao(): ConfiguracaoAreaMedica {
  const base = configuredAppUrl();
  return {
    email: {
      dominio: inboundDomain(),
      chave: tem('RESEND_API_KEY'),
      segredo: tem('RESEND_WEBHOOK_SECRET'),
      webhook_url: `${base}/api/assistants/comprador/inbound`,
    },
    btg: {
      habilitado: btgConfigurado(),
      client_id: tem('BTG_CLIENT_ID'),
      client_secret: tem('BTG_CLIENT_SECRET'),
      webhook_secret: tem('BTG_WEBHOOK_SECRET'),
      redirect_uri: redirectUri(),
      webhook_url: `${base}/api/medico/btg/webhook`,
    },
  };
}
