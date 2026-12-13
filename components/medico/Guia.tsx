'use client';

import { ArrowLeft, Banknote, BellRing, CalendarDays, FileSpreadsheet, FileText, MessageCircle, Printer, Send, Settings2, Stethoscope } from 'lucide-react';
import { AppNaMao } from './AppNaMao';

// Guia de uso da Área Médica (sub-projeto 115). Escrito para o médico que
// "é zero de automação": um passo por vez, o que fazer e o que o sistema faz
// sozinho. Pouco texto; os títulos contam a história. Imprime como PDF.

const PASSOS = [
  {
    icone: Settings2,
    titulo: 'Cadastre os hospitais e o contador',
    onde: 'Cadastros',
    voce: 'Nome e e-mail de cada hospital, e o e-mail do contador que emite as suas notas.',
    sistema: 'Mostra quais contatos e autorizações faltam para cada tarefa.',
  },
  {
    icone: BellRing,
    titulo: 'Informe o seu e-mail',
    onde: 'Integrações',
    voce: 'Cadastre seu endereço de e-mail e confira se os avisos por e-mail estão disponíveis.',
    sistema: 'Mostra o estado do recebimento e dos avisos. As notificações por WhatsApp ainda estão indisponíveis.',
  },
  {
    icone: CalendarDays,
    titulo: 'Marque as cirurgias na agenda',
    onde: 'Agenda',
    voce: 'Você ou a secretária pode cadastrar a data, a hora, o hospital, o paciente e o procedimento. Também é possível importar a planilha do mês.',
    sistema: 'Acompanha as cirurgias agendadas e pede confirmação depois da data.',
  },
  {
    icone: FileText,
    titulo: 'Chegou o demonstrativo? Lance',
    onde: 'Demonstrativos e notas',
    voce: 'Cole o e-mail do hospital ou importe o PDF.',
    sistema: 'Confere linha por linha com as suas cirurgias e mostra, na hora, o que o hospital deixou de fora.',
  },
  {
    icone: Send,
    titulo: 'Peça a nota e envie ao hospital',
    onde: 'Demonstrativos e notas',
    voce: 'Use "Pedir a nota ao contador". Quando ela chegar, confira a autenticidade, guarde o original e registre a nota.',
    sistema: 'Prepara os e-mails e acompanha cada etapa. Os envios e a validação fiscal automáticos dependem de autorização e configuração.',
  },
  {
    icone: FileSpreadsheet,
    titulo: 'Cobre o que ficou de fora',
    onde: 'Pendências a cobrar',
    voce: 'Revise e baixe a planilha de pendências antes de comunicar o hospital.',
    sistema: 'Organiza as pendências. Envios automáticos exigem cadastro, comprovação e autorização.',
  },
  {
    icone: Banknote,
    titulo: 'Veja o dinheiro cair',
    onde: 'Banco',
    voce: 'Importe um extrato OFX ou CSV, ou registre um pagamento recebido.',
    sistema: 'Concilia os créditos com as notas e mostra o saldo. A conexão bancária direta ainda está indisponível.',
  },
] as const;

const DIARIO = [
  ['Avisos', 'Com o serviço de e-mail disponível, você pode habilitar lembretes em Integrações.'],
  ['Agenda', 'Acompanhe as próximas cirurgias e confirme a realização pela agenda.'],
  ['Ao entrar', 'O cockpit: a receber, o que ficou sem pagamento, e o que fazer agora. Cada peça abre a tela certa.'],
] as const;

export function Guia() {
  return (
    <div className="mx-auto max-w-4xl px-5 pb-16 sm:px-8 lg:px-10 lg:py-10">
      <style>{`@media print { nav, header, .nao-imprime { display: none !important } body { background: white } }`}</style>
      <div className="nao-imprime mb-6 flex flex-wrap items-center justify-between gap-3">
        <a href="/area-medica" className="inline-flex items-center gap-1.5 text-sm font-medium text-neutral-600 hover:text-neutral-900">
          <ArrowLeft className="h-4 w-4" aria-hidden /> Voltar
        </a>
        <div className="flex gap-2">
          <button type="button" onClick={() => window.print()} className="inline-flex h-10 items-center gap-2 rounded-full bg-neutral-100 px-4 text-sm font-semibold hover:bg-neutral-200">
            <Printer className="h-4 w-4" aria-hidden /> Imprimir ou salvar em PDF
          </button>
        </div>
      </div>

      <header className="flex items-center gap-3">
        <span className="grid h-12 w-12 place-items-center rounded-2xl bg-medico text-white">
          <Stethoscope className="h-6 w-6" aria-hidden />
        </span>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Como usar a Área Médica</h1>
          <p className="text-sm text-neutral-500">Acompanhe cirurgias, demonstrativos, notas e pagamentos.</p>
        </div>
      </header>

      <section className="nao-imprime mt-8 overflow-hidden rounded-[2rem] bg-[#061230] p-5 text-white shadow-[0_18px_50px_rgba(10,31,77,0.25)]">
        <AppNaMao />
      </section>

      <section className="mt-10">
        <h2 className="text-lg font-semibold">Sete passos</h2>
        <ol className="mt-4 space-y-4">
          {PASSOS.map((p, i) => (
            <li key={p.titulo} className="rounded-3xl bg-white p-5 ring-1 ring-black/[0.06] break-inside-avoid">
              <div className="flex items-start gap-4">
                <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-medico/10 text-medico">
                  <p.icone className="h-5 w-5" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold uppercase tracking-wider text-medico">
                    Passo {i + 1} · {p.onde}
                  </p>
                  <h3 className="mt-0.5 text-base font-semibold">{p.titulo}</h3>
                  <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
                    <div className="rounded-2xl bg-neutral-50 p-3">
                      <dt className="text-xs font-semibold text-neutral-500">Você faz</dt>
                      <dd className="mt-1">{p.voce}</dd>
                    </div>
                    <div className="rounded-2xl bg-medico/5 p-3">
                      <dt className="text-xs font-semibold text-medico">O app faz</dt>
                      <dd className="mt-1">{p.sistema}</dd>
                    </div>
                  </dl>
                </div>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section className="mt-10 rounded-3xl bg-white p-5 ring-1 ring-black/[0.06] break-inside-avoid">
        <h2 className="text-lg font-semibold">No dia a dia</h2>
        <ul className="mt-3 divide-y divide-neutral-200">
          {DIARIO.map(([quando, oQue]) => (
            <li key={quando} className="flex gap-4 py-3 text-sm">
              <span className="w-28 shrink-0 font-semibold">{quando}</span>
              <span className="text-neutral-700">{oQue}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-10 rounded-3xl bg-medico p-5 text-white break-inside-avoid">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <MessageCircle className="h-5 w-5" aria-hidden /> Precisa de ajuda?
        </h2>
        <p className="mt-1 text-sm text-white/85">Fale com a 2B Supply pelo WhatsApp (21) 99979-2912 ou por comercial@2bsupply.com.br. Entrada do sistema: 2bsupply.ia.br/medicos</p>
      </section>
    </div>
  );
}
