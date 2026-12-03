import { notFound } from 'next/navigation';

import { AreaMedicaRoot } from '@/components/medico/AreaMedicaRoot';
import { ShellDoMedico } from '@/components/medico/ShellDoMedico';
import { estadoDeExemplo } from '@/lib/medico/exemplo';
import { AUTOMACAO_VAZIA } from '@/lib/medico/types';
import { fluxosDaAutomacao } from '@/lib/medico/automacao-fluxos';
import { hojeEmBrasilia } from '@/lib/vitrine/datas';

export const dynamic = 'force-dynamic';

// Prévia LOCAL do app com dados de exemplo em memória, para ver e ajustar o
// visual sem login. Só existe em desenvolvimento: em produção responde 404.
export default function PreviaDoApp({ searchParams }: { searchParams: { aba?: string } }) {
  if (process.env.NODE_ENV === 'production') notFound();
  const hoje = hojeEmBrasilia();
  const base = estadoDeExemplo(hoje);
  const integracoes = { whatsapp: true, email_envio: true, email_entrada: 'medico-exemplo@entrada.2bsupply.ia.br', super_admin: false, btg: false, email_recebido: false } as const;
  const estado = { ...base, hospitais: base.hospitais.map((h) => ({ ...h, exemplo: false })), integracoes };
  return (
    <ShellDoMedico>
      <AreaMedicaRoot
        hoje={hoje}
        abaInicial={searchParams.aba}
        estadoInicial={{ ...estado, automacao: { ...AUTOMACAO_VAZIA, status: 'ativa', agendador_disponivel: true, proxima_execucao_em: new Date(Date.now() + 60 * 60 * 1000).toISOString(), fluxos: fluxosDaAutomacao(estado) } }}
      />
    </ShellDoMedico>
  );
}
