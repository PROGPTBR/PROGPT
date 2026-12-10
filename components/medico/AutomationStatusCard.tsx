'use client';

import { AlertCircle, Bot, Loader2, Pause, Play, RotateCw, Settings2 } from 'lucide-react';

import type { AutomationOverview } from '@/lib/medico/types';

const horario = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
    : null;

type Cor = 'emerald' | 'amber' | 'blue' | 'red';

const conteudo = (automacao: AutomationOverview): { cor: Cor; rotulo: string; titulo: string; descricao: string } => {
  switch (automacao.status) {
    case 'ativa':
      return { cor: 'emerald', rotulo: 'Ligada', titulo: `Automação ligada, próxima verificação${horario(automacao.proxima_execucao_em) ? ` às ${horario(automacao.proxima_execucao_em)}` : ' em breve'}.`, descricao: 'O sistema vai verificar e-mails, anexos e pendências automaticamente.' };
    case 'pausada':
      return { cor: 'amber', rotulo: 'Pausada', titulo: 'Sua automação está pausada.', descricao: 'As verificações automáticas estão temporariamente suspensas.' };
    case 'executando':
      return { cor: 'blue', rotulo: 'Executando', titulo: 'Automação em execução.', descricao: 'O sistema está verificando seus dados e pendências.' };
    case 'desativada_servidor':
      return { cor: 'amber', rotulo: 'Desativada no servidor', titulo: 'As verificações automáticas estão desativadas.', descricao: 'O status muda quando o agendador do servidor for habilitado.' };
    case 'indisponivel_conta':
      return { cor: 'amber', rotulo: 'Indisponível nesta conta', titulo: 'A automação ainda não foi liberada para esta conta.', descricao: 'Consulte as etapas disponíveis em Automações.' };
    case 'erro':
      return { cor: 'amber', rotulo: 'Tentando de novo', titulo: 'A última verificação não terminou.', descricao: automacao.ultimo_erro || 'O sistema tenta de novo sozinho na próxima rodada.' };
    case 'incompleta':
      return { cor: 'amber', rotulo: 'Configuração', titulo: 'Falta pouco para deixar tudo no automático.', descricao: 'Siga o passo a passo: cada passo abre a tela certa.' };
    default:
      return { cor: 'red', rotulo: 'Desligada', titulo: 'Sua automação está desligada.', descricao: 'Ative a automação para que o sistema faça as verificações automaticamente, mesmo quando você estiver offline.' };
  }
};

const classes = {
  emerald: 'bg-emerald-100 text-emerald-800 before:bg-emerald-500',
  amber: 'bg-amber-100 text-amber-900 before:bg-amber-500',
  blue: 'bg-blue-100 text-blue-800 before:bg-blue-600',
  red: 'bg-red-100 text-red-800 before:bg-red-500',
} as const;

export function AutomationStatusCard({ automacao, ocupado, gerenciar, verAutomacoes }: { automacao: AutomationOverview; ocupado: boolean; gerenciar: (acao: 'ativar' | 'pausar' | 'executar') => void; verAutomacoes: () => void }) {
  const c = conteudo(automacao);
  const primaria = automacao.status === 'pausada' ? 'Reativar automação' : automacao.status === 'inativa' ? 'Ligar automação' : automacao.status === 'incompleta' ? 'Concluir configuração' : automacao.status === 'erro' ? 'Verificar agora' : null;
  return (
    <section aria-labelledby="automacao-card-titulo" className="order-2 mx-4 mt-4 rounded-[1.75rem] border border-blue-200 bg-gradient-to-r from-blue-50 to-indigo-50/70 p-4 shadow-[0_12px_30px_rgba(30,64,175,0.06)] sm:mx-6 sm:p-5 lg:mx-0 lg:mt-6">
      <div className="flex flex-col gap-4 xl:flex-row xl:items-center">
        <div className="flex min-w-0 flex-1 items-start gap-4">
          <span className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-blue-100 text-medico ring-1 ring-blue-200">
            {automacao.status === 'executando' ? <Loader2 className="h-7 w-7 animate-spin" aria-hidden /> : automacao.status === 'erro' ? <AlertCircle className="h-7 w-7" aria-hidden /> : <Bot className="h-7 w-7" aria-hidden />}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 id="automacao-card-titulo" className="text-lg font-semibold text-neutral-950">Automação</h2>
              <span className={`relative inline-flex items-center rounded-full py-1 pl-6 pr-3 text-xs font-semibold before:absolute before:left-2.5 before:h-2 before:w-2 before:rounded-full ${classes[c.cor]}`}>{c.rotulo}</span>
            </div>
            <p className="mt-1 font-semibold text-neutral-950">{c.titulo}</p>
            <p className="mt-0.5 text-sm text-neutral-600">{c.descricao}</p>
            {automacao.status === 'erro' && automacao.agendador_disponivel && (
              <p className="mt-0.5 text-sm text-neutral-600">Os documentos recebidos por e-mail são processados na próxima rodada automática.</p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-blue-200 xl:border-l xl:pl-5">
          {primaria && automacao.status !== 'incompleta' && automacao.agendador_disponivel && (
            <button type="button" disabled={ocupado} onClick={() => gerenciar(automacao.status === 'erro' ? 'executar' : 'ativar')} className="inline-flex h-10 items-center gap-2 rounded-full bg-medico px-4 text-sm font-semibold text-white transition hover:bg-medico/90 disabled:opacity-60">
              {ocupado ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : automacao.status === 'erro' ? <RotateCw className="h-4 w-4" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />}{primaria}
            </button>
          )}
          <button type="button" onClick={verAutomacoes} className="inline-flex h-10 items-center gap-2 rounded-full px-3 text-sm font-semibold text-medico hover:bg-blue-100"><Settings2 className="h-4 w-4" aria-hidden />{automacao.status === 'incompleta' ? 'Ver o passo a passo' : 'Ver automações'}</button>
          {automacao.status === 'ativa' && <button type="button" disabled={ocupado} onClick={() => gerenciar('pausar')} className="inline-flex h-10 items-center gap-2 rounded-full px-3 text-sm font-semibold text-medico hover:bg-blue-100 disabled:opacity-60"><Pause className="h-4 w-4" aria-hidden /> Pausar</button>}
        </div>
      </div>
    </section>
  );
}
