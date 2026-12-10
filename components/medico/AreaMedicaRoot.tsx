'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Bot, CalendarDays, Compass, ChevronDown, CircleHelp, Copy, Eye, EyeOff, FileText, GitCompareArrows, Home, Landmark, LayoutGrid, LogOut, MessageCircle, MoreHorizontal, Paperclip, Plug, Plus, Send, Settings2, Sparkles, Stethoscope, UserPlus, Zap } from 'lucide-react';
import { toast } from 'sonner';

import { supabaseBrowser } from '@/lib/db/supabase-browser';
import { TOUR_ABA_EVENT } from '@/lib/onboarding/tour-state';
import { abrirTourMedico, TourMedico } from './TourMedico';
import { avisos, ciclosMensais, pendencias, resumo } from '@/lib/medico/conciliacao';
import { previsaoDoMes, relatorioDaSemana } from '@/lib/medico/previsao';
import { aConfirmar, pagamentosRecentes, primeirosPassos } from '@/lib/medico/primeiros-passos';
import type { EstadoMedico } from '@/lib/medico/types';
import { Agenda, MiniCalendario } from './Agenda';
import { cirurgiaRealizada } from '@/lib/medico/agenda';
import { Automacoes } from './Automacoes';
import { AutomationStatusCard } from './AutomationStatusCard';
import { Banco } from './Banco';
import { Cadastros } from './Cadastros';
import { Configuracoes } from './Configuracoes';
import { Cirurgias, situacao } from './Cirurgias';
import { Conciliacao } from './Conciliacao';
import { Cockpit } from './Cockpit';
import { Demonstrativos } from './Demonstrativos';
import { Documentos } from './Documentos';
import { Indicar } from './Indicar';
import { Integracoes } from './Integracoes';
import { Pendencias } from './Pendencias';
import { Botao, brl, chamar, Info, type PropsDaAba } from './ui';

// Área Médica (sub-projeto 100): o controle que o cirurgião fazia em planilha.
// Cirurgia feita → demonstrativo do hospital → nota do contador → nota enviada
// → pagamento. O que foi feito e não apareceu em demonstrativo vira cobrança.

const ABAS = [
  { id: 'visao', rotulo: 'Visão geral', icone: Home },
  { id: 'cirurgias', rotulo: 'Cirurgias', icone: Stethoscope },
  { id: 'demonstrativos', rotulo: 'Demonstrativos e notas', icone: FileText },
  { id: 'conciliacao', rotulo: 'Conciliação', icone: GitCompareArrows },
  { id: 'pendencias', rotulo: 'Pendências a cobrar', icone: Send },
  { id: 'agenda', rotulo: 'Agenda', icone: CalendarDays },
  { id: 'documentos', rotulo: 'Documentos', icone: Paperclip },
  { id: 'banco', rotulo: 'Banco', icone: Landmark },
  { id: 'cadastros', rotulo: 'Cadastros', icone: Settings2 },
  { id: 'integracoes', rotulo: 'Integrações', icone: Plug },
  { id: 'automacoes', rotulo: 'Automações', icone: Bot },
  { id: 'configuracoes', rotulo: 'Configurações', icone: Settings2 },
  { id: 'indicar', rotulo: 'Indicar um colega', icone: UserPlus },
] as const;
type Aba = (typeof ABAS)[number]['id'];

// No celular a Área Médica vira aplicativo: barra fixa embaixo com o que o
// médico usa todo dia; o resto fica em "Mais".
const BARRA: { id: Aba | 'mais'; rotulo: string; icone: typeof Home }[] = [
  { id: 'visao', rotulo: 'Início', icone: Home },
  { id: 'cirurgias', rotulo: 'Cirurgias', icone: Stethoscope },
  { id: 'demonstrativos', rotulo: 'Notas', icone: FileText },
  { id: 'pendencias', rotulo: 'Cobrar', icone: Send },
  { id: 'mais', rotulo: 'Mais', icone: MoreHorizontal },
];
const NO_MAIS: Aba[] = ['conciliacao', 'agenda', 'documentos', 'banco', 'cadastros', 'integracoes', 'automacoes', 'configuracoes', 'indicar'];

/** Atalho da tela inicial: abre a aba já com a janela certa. */
export type Atalho = 'nova-cirurgia' | 'demonstrativo' | 'direto' | 'importar-cirurgias' | 'importar-demonstrativo';

export function AreaMedicaRoot({
  estadoInicial,
  hoje,
  abaInicial,
  aviso,
  linkDoSistema = false,
  mostrarTour = false,
}: {
  estadoInicial: EstadoMedico;
  hoje: string;
  abaInicial?: string;
  aviso?: { ok: boolean; texto: string };
  /** Conta da equipe: mostra o caminho de volta para o sistema de compras. */
  linkDoSistema?: boolean;
  /** Primeiro acesso: o tour abre sozinho (sub-projeto 120). */
  mostrarTour?: boolean;
}) {
  const [estado, setEstado] = useState(estadoInicial);
  const [aba, setAba] = useState<Aba>(
    ABAS.some((a) => a.id === abaInicial) ? (abaInicial as Aba) : 'visao',
  );
  // Volta do login do BTG: mostra uma vez o resultado da ligação.
  useEffect(() => {
    if (!aviso) return;
    if (aviso.ok) toast.success(aviso.texto);
    else toast.error(aviso.texto);
    const url = new URL(window.location.href);
    url.searchParams.delete('banco');
    url.searchParams.delete('motivo');
    window.history.replaceState(window.history.state, '', url);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [carregandoExemplo, setCarregandoExemplo] = useState(false);
  const [abrir, setAbrir] = useState<Atalho | null>(null);
  const [mais, setMais] = useState(false);
  const [automacaoOcupada, setAutomacaoOcupada] = useState(false);
  // O cockpit é a tela de entrada: abre primeiro, a menos que o endereço já peça uma aba ou a conta esteja vazia.
  const [noCockpit, setNoCockpit] = useState(!abaInicial && estadoInicial.hospitais.length > 0);
  const irPara = useCallback((a: Aba, atalho: Atalho | null = null) => {
    setAbrir(atalho);
    setAba(a);
    setMais(false);
    const url = new URL(window.location.href);
    url.searchParams.set('aba', a);
    url.hash = '';
    window.history.replaceState(window.history.state, '', url);
    window.scrollTo?.({ top: 0 });
  }, []);
  // O tour pede a aba de cada passo; fora do cockpit, para a tela aparecer.
  useEffect(() => {
    const aoPedir = (e: Event) => {
      const id = (e as CustomEvent<unknown>).detail;
      if (typeof id === 'string' && ABAS.some((a) => a.id === id)) {
        setNoCockpit(false);
        irPara(id as Aba);
      }
    };
    window.addEventListener(TOUR_ABA_EVENT, aoPedir);
    return () => window.removeEventListener(TOUR_ABA_EVENT, aoPedir);
  }, [irPara]);
  const sairDoCockpit = useCallback(() => setNoCockpit(false), []);

  const ultimaConsulta = useRef(0);
  const recarregar = useCallback(async () => {
    const consulta = ++ultimaConsulta.current;
    const r = await chamar<EstadoMedico>('GET', '');
    if (consulta !== ultimaConsulta.current) return;
    if (r.ok) setEstado(r.dados);
    else toast.error('Não foi possível atualizar a página. Recarregue para conferir o estado mais recente.');
  }, []);

  useEffect(() => {
    if (aba !== 'automacoes' || automacaoOcupada) return;
    let consulta = 0;
    async function revalidar() {
      const atual = ++consulta;
      const r = await chamar<EstadoMedico['automacao']>('GET', '/automacoes');
      if (r.ok && atual === consulta) setEstado((anterior) => ({ ...anterior, automacao: r.dados }));
    }
    void revalidar();
    window.addEventListener('focus', revalidar);
    return () => {
      consulta++;
      window.removeEventListener('focus', revalidar);
    };
  }, [aba, automacaoOcupada]);

  const enviar = useCallback<PropsDaAba['enviar']>(
    async (metodo, caminho, corpo, sucesso) => {
      const r = await chamar(metodo, caminho, corpo);
      if (!r.ok) {
        toast.error(r.mensagem);
        return null;
      }
      await recarregar();
      if (sucesso) toast.success(sucesso);
      return r.dados as never;
    },
    [recarregar],
  );

  const gerenciarAutomacao = useCallback(async (acao: 'ativar' | 'pausar' | 'executar') => {
    setAutomacaoOcupada(true);
    const r = await chamar<EstadoMedico['automacao']>(acao === 'executar' ? 'POST' : 'PATCH', '/automacoes', acao === 'executar' ? undefined : { acao });
    setAutomacaoOcupada(false);
    if (!r.ok) {
      toast.error(r.mensagem);
      return;
    }
    setEstado((atual) => ({ ...atual, automacao: r.dados }));
    if (acao !== 'pausar' && r.dados.status === 'erro') return void toast.message(r.dados.ultimo_erro);
    toast.success(acao === 'pausar' ? 'Automação pausada.' : acao === 'ativar' ? 'Automação ativada.' : 'Verificação concluída.');
  }, []);

  async function sair() {
    await supabaseBrowser().auth.signOut().catch(() => undefined);
    window.location.href = '/medicos';
  }

  const temExemplo = estado.hospitais.some((h) => h.exemplo);
  const props: PropsDaAba = { estado, hoje, enviar, recarregar, irPara: (a) => irPara(a) };
  const nPendentes = useMemo(() => pendencias(estado.cirurgias, estado.hospitais, hoje, estado.demonstrativos).filter((p) => p.atrasada).length, [estado, hoje]);
  const novas = { cirurgias: estado.entradas.filter((e) => e.canal === 'whatsapp').length, demonstrativos: estado.entradas.filter((e) => e.canal === 'email').length };

  async function exemplo(metodo: 'POST' | 'DELETE') {
    setCarregandoExemplo(true);
    await enviar(metodo, '/exemplo', undefined, metodo === 'POST' ? 'Exemplo carregado.' : 'Exemplo apagado.');
    setCarregandoExemplo(false);
    if (metodo === 'POST') setAba('visao');
  }

  return (
    <div className="lg:pl-64">
      <TourMedico inicial={mostrarTour} aoAbrir={sairDoCockpit} />
      {noCockpit && estado.hospitais.length > 0 && (
        <Cockpit
          estado={estado}
          hoje={hoje}
          entrar={(destino) => {
            setNoCockpit(false);
            irPara(destino);
          }}
        />
      )}
      {/* Computador: menu lateral fixo, de cima a baixo */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-64 flex-col bg-medico-escuro text-white lg:flex">
        <div className="flex h-16 items-center gap-2.5 px-6 text-base font-semibold">
          <span className="grid h-9 w-9 place-items-center rounded-full bg-white/10 ring-1 ring-white/20">
            <Stethoscope className="h-5 w-5" aria-hidden />
          </span>
          Área Médica
        </div>
        <nav className="flex-1 space-y-0.5 overflow-y-auto px-3 py-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" aria-label="Menu da Área Médica">
          {ABAS.map((a) => {
            const ativa = aba === a.id;
            const aviso = a.id === 'pendencias' ? nPendentes : a.id === 'cirurgias' ? novas.cirurgias : a.id === 'demonstrativos' ? novas.demonstrativos : 0;
            return (
              <button
                key={a.id}
                type="button"
                onClick={() => irPara(a.id)}
                aria-current={ativa ? 'page' : undefined}
                data-tour={`medico-nav-${a.id}`}
                className={`flex w-full items-center gap-3 rounded-2xl px-3.5 py-2.5 text-left text-sm font-medium transition ${ativa ? 'bg-white text-medico-escuro' : 'text-white/75 hover:bg-white/10 hover:text-white'}`}
              >
                <a.icone className="h-5 w-5 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1 truncate">{a.rotulo}</span>
                {aviso > 0 && <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${a.id === 'pendencias' ? 'bg-red-500 text-white' : 'bg-medico-claro text-white'}`}>{aviso}</span>}
              </button>
            );
          })}
        </nav>
        <div className="space-y-0.5 border-t border-white/10 p-3">
          <button type="button" onClick={() => setNoCockpit(true)} className="flex w-full items-center gap-3 rounded-2xl px-3.5 py-2.5 text-left text-sm font-medium text-white/75 hover:bg-white/10 hover:text-white">
            <LayoutGrid className="h-5 w-5" aria-hidden /> Cockpit
          </button>
          <a href="/area-medica/guia" className="flex items-center gap-3 rounded-2xl px-3.5 py-2.5 text-sm font-medium text-white/75 hover:bg-white/10 hover:text-white">
            <CircleHelp className="h-5 w-5" aria-hidden /> Como usar
          </a>
          <button type="button" onClick={abrirTourMedico} className="flex w-full items-center gap-3 rounded-2xl px-3.5 py-2.5 text-left text-sm font-medium text-white/75 hover:bg-white/10 hover:text-white">
            <Compass className="h-5 w-5" aria-hidden /> Ver o tour
          </button>
          {linkDoSistema && (
            <a href="/chat" className="flex items-center gap-3 rounded-2xl px-3.5 py-2.5 text-sm font-medium text-white/75 hover:bg-white/10 hover:text-white">
              <ArrowRight className="h-5 w-5 rotate-180" aria-hidden /> Sistema de compras
            </a>
          )}
          <button type="button" onClick={sair} className="flex w-full items-center gap-3 rounded-2xl px-3.5 py-2.5 text-left text-sm font-medium text-white/75 hover:bg-white/10 hover:text-white">
            <LogOut className="h-5 w-5" aria-hidden /> Sair
          </button>
        </div>
      </aside>

    <div className="space-y-5 pb-28 sm:pb-8 lg:space-y-0 lg:pb-0">
      <h1 className="sr-only">Área Médica</h1>

      <nav className="hidden gap-1 overflow-x-auto border-b border-neutral-200 px-4 [scrollbar-width:none] sm:flex lg:hidden [&::-webkit-scrollbar]:hidden" aria-label="Seções da Área Médica">
        {ABAS.map((a) => (
          <button
            key={a.id}
            type="button"
            onClick={() => irPara(a.id)}
            aria-current={aba === a.id ? 'page' : undefined}
            className={`whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition ${
              aba === a.id ? 'border-medico text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            {a.rotulo}
            {(a.id === 'cirurgias' || a.id === 'demonstrativos') && novas[a.id] > 0 && (
              <span className="ml-1.5 rounded-full bg-medico/15 px-1.5 py-0.5 text-[11px] font-semibold text-medico" title="Chegou e espera conferência">{novas[a.id]}</span>
            )}
            {a.id === 'pendencias' && nPendentes > 0 && (
              <span className="ml-1.5 rounded-full bg-red-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-red-700 dark:text-red-300">{nPendentes}</span>
            )}
          </button>
        ))}
      </nav>

      {aba === 'visao' && <VisaoGeral {...props} irPara={irPara} carregarExemplo={() => exemplo('POST')} carregando={carregandoExemplo} automacaoOcupada={automacaoOcupada} gerenciarAutomacao={(acao) => void gerenciarAutomacao(acao)} />}
      <div className={aba === 'visao' ? 'hidden' : 'px-4 sm:px-6 lg:px-10 lg:py-9'}>
      {aba === 'cirurgias' && <Cirurgias key={abrir ?? 'lista'} {...props} abrir={abrir} />}
      {aba === 'demonstrativos' && <Demonstrativos key={abrir ?? 'lista'} {...props} abrir={abrir} />}
      {aba === 'conciliacao' && <Conciliacao {...props} />}
      {aba === 'pendencias' && <Pendencias {...props} />}
      {aba === 'agenda' && <Agenda {...props} />}
      {aba === 'indicar' && <Indicar {...props} />}
      {aba === 'documentos' && <Documentos {...props} />}
      {aba === 'banco' && <Banco {...props} />}
      {aba === 'cadastros' && <Cadastros {...props} />}
      {aba === 'integracoes' && <Integracoes {...props} />}
      {aba === 'automacoes' && <Automacoes {...props} ocupado={automacaoOcupada} gerenciar={(acao) => void gerenciarAutomacao(acao)} />}
      {aba === 'configuracoes' && <Configuracoes recarregar={recarregar} />}
      </div>

      {temExemplo && (
        <p className="mx-4 flex items-center justify-between gap-3 rounded-2xl bg-amber-100 px-3.5 py-2 text-xs text-amber-900 sm:mx-6 lg:mx-10 lg:mb-6 lg:w-fit lg:gap-6">
          Dados de exemplo
          <button type="button" disabled={carregandoExemplo} onClick={() => exemplo('DELETE')} className="font-semibold underline underline-offset-2">
            Apagar
          </button>
        </p>
      )}

      {mais && (
        <div className="fixed inset-0 z-40 flex items-end bg-black/40 sm:hidden" onClick={() => setMais(false)}>
          <div className="w-full rounded-t-3xl border-t border-border bg-background p-4 pb-28" onClick={(e) => e.stopPropagation()}>
            <div aria-hidden className="mx-auto mb-3 h-1 w-10 rounded-full bg-muted" />
            {ABAS.filter((a) => NO_MAIS.includes(a.id)).map((a) => (
              <button key={a.id} type="button" onClick={() => irPara(a.id)} className="flex w-full items-center gap-3 rounded-2xl px-3 py-3.5 text-left text-sm font-medium hover:bg-neutral-100">
                <a.icone className="h-5 w-5 text-medico" aria-hidden />
                <span className="flex-1">{a.rotulo}</span>
                <ArrowRight className="h-4 w-4 text-neutral-400" aria-hidden />
              </button>
            ))}
            <button type="button" onClick={() => { setMais(false); setNoCockpit(true); }} className="flex w-full items-center gap-3 rounded-2xl px-3 py-3.5 text-left text-sm font-medium hover:bg-neutral-100">
              <LayoutGrid className="h-5 w-5 text-medico" aria-hidden />
              <span className="flex-1">Cockpit</span>
              <ArrowRight className="h-4 w-4 text-neutral-400" aria-hidden />
            </button>
            <a href="/area-medica/guia" className="flex w-full items-center gap-3 rounded-2xl px-3 py-3.5 text-sm font-medium hover:bg-neutral-100">
              <CircleHelp className="h-5 w-5 text-medico" aria-hidden />
              <span className="flex-1">Como usar</span>
              <ArrowRight className="h-4 w-4 text-neutral-400" aria-hidden />
            </a>
            <button type="button" onClick={() => { setMais(false); abrirTourMedico(); }} className="flex w-full items-center gap-3 rounded-2xl px-3 py-3.5 text-left text-sm font-medium hover:bg-neutral-100">
              <Compass className="h-5 w-5 text-medico" aria-hidden />
              <span className="flex-1">Ver o tour</span>
              <ArrowRight className="h-4 w-4 text-neutral-400" aria-hidden />
            </button>
            {linkDoSistema && (
              <a href="/chat" className="flex w-full items-center gap-3 rounded-2xl px-3 py-3.5 text-sm font-medium text-neutral-600 hover:bg-neutral-100">
                <ArrowRight className="h-5 w-5 rotate-180" aria-hidden /> Sistema de compras
              </a>
            )}
          </div>
        </div>
      )}

      <nav aria-label="Navegação do aplicativo" className="fixed inset-x-0 bottom-0 z-50 border-t border-neutral-200 bg-white sm:hidden" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
        <ul className="grid grid-cols-5">
          {BARRA.map((b) => {
            const ativa = b.id === 'mais' ? mais || NO_MAIS.includes(aba) : !mais && aba === b.id;
            const novo = (b.id === 'pendencias' && nPendentes > 0) || (b.id === 'cirurgias' && novas.cirurgias > 0) || (b.id === 'demonstrativos' && novas.demonstrativos > 0);
            return (
              <li key={b.id}>
                <button
                  type="button"
                  onClick={() => (b.id === 'mais' ? setMais((v) => !v) : irPara(b.id))}
                  aria-current={ativa ? 'page' : undefined}
                  data-tour={`medico-nav-${b.id}`}
                  className={`flex w-full flex-col items-center gap-1 pb-2 pt-2.5 text-[10px] font-medium ${ativa ? 'text-medico' : 'text-neutral-500'}`}
                >
                  <span className={`relative grid h-9 w-12 place-items-center rounded-full transition ${ativa ? 'bg-medico/10' : ''}`}>
                    <b.icone className="h-[22px] w-[22px]" strokeWidth={ativa ? 2.4 : 1.8} aria-hidden />
                    {novo && <span className={`absolute right-2 top-1 h-2 w-2 rounded-full ring-2 ring-white ${b.id === 'pendencias' ? 'bg-red-500' : 'bg-medico-claro'}`} aria-hidden />}
                  </span>
                  {b.rotulo}
                </button>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
    </div>
  );
}

const dataBrCurta = (iso: string) => iso.split('-').reverse().slice(0, 2).join('/');
const MESES_CURTOS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

const CHAVE_OCULTAR = 'progpt_medico_ocultar_valores_v1';

function VisaoGeral({
  estado,
  hoje,
  enviar,
  irPara,
  carregarExemplo,
  carregando,
  automacaoOcupada,
  gerenciarAutomacao,
}: PropsDaAba & { irPara: (a: Aba, atalho?: Atalho | null) => void; carregarExemplo: () => void; carregando: boolean; automacaoOcupada: boolean; gerenciarAutomacao: (acao: 'ativar' | 'pausar' | 'executar') => void }) {
  // Como em aplicativo de banco: dá para esconder os valores (consultório, sala de espera).
  const [oculto, setOculto] = useState(false);
  useEffect(() => {
    try {
      setOculto(window.localStorage.getItem(CHAVE_OCULTAR) === '1');
    } catch {
      /* sem armazenamento: começa mostrando */
    }
  }, []);
  const alternar = () =>
    setOculto((v) => {
      try {
        window.localStorage.setItem(CHAVE_OCULTAR, v ? '0' : '1');
      } catch {
        /* ignora */
      }
      return !v;
    });
  const dinheiro = (v: number) => (oculto ? 'R$ ••••' : brl(v));
  const r = useMemo(() => resumo(estado.demonstrativos, estado.cirurgias, hoje, estado.hospitais), [estado, hoje]);
  const fila = useMemo(() => avisos(estado.demonstrativos, estado.cirurgias, estado.hospitais, hoje), [estado, hoje]);
  const [mesAberto, setMesAberto] = useState<string | null>(null);
  const passos = useMemo(() => primeirosPassos(estado), [estado]);
  const faltam = passos.filter((p) => !p.feito);
  const confirmar = useMemo(() => aConfirmar(estado.cirurgias, hoje), [estado.cirurgias, hoje]);
  const pagos = useMemo(() => pagamentosRecentes(estado.demonstrativos, hoje), [estado.demonstrativos, hoje]);
  const nomeDo = (id: string) => estado.hospitais.find((h) => h.id === id)?.nome ?? 'Hospital';
  const ciclos = useMemo(() => ciclosMensais(estado.cirurgias, estado.demonstrativos, hoje, estado.hospitais), [estado, hoje]);
  const previsao = useMemo(() => previsaoDoMes(estado, hoje), [estado, hoje]);
  const relatorio = useMemo(() => relatorioDaSemana(estado, hoje), [estado, hoje]);
  async function copiarRelatorio() {
    try {
      await navigator.clipboard.writeText(relatorio);
      toast.success('Relatório copiado. Cole no WhatsApp.');
    } catch {
      toast.error('Não consegui copiar. Use o botão do WhatsApp.');
    }
  }

  const semHospital = estado.hospitais.length === 0;
  const atalhos = [
    ['Importar cirurgias', Plus, () => irPara('cirurgias', 'importar-cirurgias')],
    ['Importar demonstrativo', FileText, () => irPara('demonstrativos', 'importar-demonstrativo')],
    ['Conciliação', GitCompareArrows, () => irPara('conciliacao')],
    ['Pagou na hora', Zap, () => irPara('demonstrativos', 'direto')],
    ['Cobrar', Send, () => irPara('pendencias')],
    ['Agenda', CalendarDays, () => irPara('agenda')],
    ['Anexar', Paperclip, () => irPara('documentos')],
    ['Banco', Landmark, () => irPara('banco')],
    ['Indicar', UserPlus, () => irPara('indicar')],
  ] as const;
  const linhas = [
    { rotulo: 'Recebido neste mês', valor: dinheiro(r.recebidoNoMes), info: 'Soma dos pagamentos confirmados neste mês.', ir: 'demonstrativos' as Aba, alerta: false },
    { rotulo: 'Cirurgias sem pagamento', valor: String(r.pendentes), info: 'Cirurgias que já deveriam ter sido pagas: o demonstrativo do mês veio sem elas, ou o prazo dele passou.', ir: 'pendencias' as Aba, alerta: r.pendentes > 0 },
    { rotulo: 'Pago a menos', valor: dinheiro(r.pagoAMenos), info: 'Diferença entre o que o demonstrativo dizia e o que caiu na conta.', ir: 'demonstrativos' as Aba, alerta: r.pagoAMenos > 0 },
  ];

  const sinaisJsx = (
    <>
      {confirmar.length > 0 && (
        <ul className="mb-3 space-y-2 px-4 sm:px-6 lg:px-0" aria-label="Aconteceu?">
          {confirmar.map((c) => (
            <li key={c.id} className="rounded-2xl bg-medico/5 px-4 py-3 text-sm ring-1 ring-medico/20">
              <p className="font-medium">
                {c.data === hoje ? 'Hoje' : dataBrCurta(c.data)}
                {c.hora && `, ${c.hora}`}: {c.procedimento || 'cirurgia'} no {nomeDo(c.hospital_id)}. Aconteceu?
              </p>
              <div className="mt-2 flex gap-2">
                <Botao onClick={() => void enviar('PATCH', `/cirurgias/${c.id}`, { acao: 'confirmar', revisao_agenda: c.revisao_agenda ?? 0 }, 'Cirurgia confirmada. Agora ela segue para o demonstrativo.')}>Sim, aconteceu</Botao>
                <Botao tipo="secundario" onClick={() => void enviar('PATCH', `/cirurgias/${c.id}`, { acao: 'cancelar', revisao_agenda: c.revisao_agenda ?? 0 }, 'Cirurgia cancelada. O histórico foi preservado.')}>
                  Não aconteceu
                </Botao>
              </div>
            </li>
          ))}
        </ul>
      )}
      {pagos.length > 0 && (
        <ul className="mb-3 space-y-2 px-4 sm:px-6 lg:px-0" aria-label="Caiu na conta">
          {pagos.map((d) => (
            <li key={d.id}>
              <button type="button" onClick={() => irPara('banco')} className="flex w-full items-center gap-3 rounded-2xl bg-emerald-50 px-4 py-3 text-left text-sm ring-1 ring-emerald-200 hover:bg-emerald-100">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-500" aria-hidden />
                <span className="min-w-0 flex-1 font-medium text-emerald-900">
                  Pago: {d.tipo === 'direto' ? d.pagador_nome || 'paciente' : nomeDo(d.hospital_id)}, {dinheiro(d.valor_pago ?? d.valor_total)} em {dataBrCurta(d.pago_em!)}
                </span>
                <ArrowRight className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );

  const filaJsx = fila.length > 0 ? (
    <ul className="space-y-2 px-4 sm:px-6 lg:px-0" aria-label="O que fazer agora">
              {fila.map((a, i) => (
                <li key={i}>
                  <button type="button" onClick={() => irPara(a.tipo === 'pendencia' ? 'pendencias' : 'demonstrativos')} className="flex w-full items-center gap-3 rounded-2xl bg-neutral-100 px-4 py-3.5 text-left text-sm hover:bg-neutral-200">
                    <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${a.gravidade === 'alta' ? 'bg-red-500' : 'bg-amber-400'}`} aria-hidden />
                    <span className="min-w-0 flex-1 font-medium text-neutral-900">{a.texto}</span>
                    <ArrowRight className="h-4 w-4 shrink-0 text-neutral-400" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
  ) : null;

  return (
    <div className="!-mt-5 flex flex-col lg:!mt-0 lg:grid lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] lg:items-start lg:gap-6 lg:p-10">
      <div className="contents lg:block">
      {/* Cabeçalho azul: de borda a borda no celular, cartão largo no computador */}
      <section data-tour="medico-saldo" className="relative order-1 overflow-hidden bg-gradient-to-br from-medico-escuro via-medico to-medico-claro px-5 pb-7 pt-6 text-white sm:px-8 sm:pb-9 lg:rounded-[2rem] lg:p-10 lg:shadow-[0_18px_50px_rgba(10,31,77,0.22)]">
        <svg aria-hidden viewBox="0 0 400 160" preserveAspectRatio="none" className="pointer-events-none absolute inset-x-0 bottom-0 h-24 w-full opacity-20">
          <path d="M0 120 C 60 110, 90 60, 150 78 S 250 130, 300 70 S 370 30, 400 44" fill="none" stroke="white" strokeWidth="2" />
        </svg>
        <div className="relative flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm text-white/80">Olá{estado.config.medico_nome ? `, ${estado.config.medico_nome.split(' ').slice(0, 2).join(' ')}` : ''}</p>
            <p className="mt-5 flex items-center gap-1 text-sm text-white/80">
              A receber <Info claro>Soma das notas e dos demonstrativos que ainda não foram pagos.</Info>
            </p>
            <p className="text-4xl font-semibold tracking-tight lg:text-6xl">{dinheiro(r.aReceber)}</p>
          </div>
          <button type="button" onClick={alternar} aria-label={oculto ? 'Mostrar valores' : 'Esconder valores'} aria-pressed={oculto} className="rounded-full p-2 hover:bg-white/15">
            {oculto ? <EyeOff className="h-6 w-6" aria-hidden /> : <Eye className="h-6 w-6" aria-hidden />}
          </button>
        </div>
      </section>

      {!semHospital && (
        <>
          {/* Números: linhas simples */}
          <ul className="order-1 mt-4 divide-y divide-neutral-200 border-y border-neutral-200 lg:mt-6 lg:grid lg:grid-cols-3 lg:gap-4 lg:divide-y-0 lg:border-0">
            {linhas.map((l) => (
              <li
                key={l.rotulo}
                role="button"
                tabIndex={0}
                onClick={() => irPara(l.ir)}
                onKeyDown={(e) => e.key === 'Enter' && irPara(l.ir)}
                className="flex cursor-pointer items-center gap-2 px-5 py-4 transition hover:bg-neutral-50 sm:px-8 lg:flex-col lg:items-start lg:gap-4 lg:rounded-[2rem] lg:bg-white lg:px-2 lg:py-6 xl:px-5 2xl:px-6 lg:ring-1 lg:ring-black/[0.05] lg:hover:-translate-y-0.5 lg:hover:bg-white lg:hover:shadow-lg"
              >
                <span className="flex min-w-0 flex-1 items-center gap-1 text-sm text-neutral-600" onClick={(e) => e.stopPropagation()}>
                  {l.rotulo} <Info>{l.info}</Info>
                </span>
                <button type="button" tabIndex={-1} className="flex min-w-0 max-w-full items-center gap-2 lg:gap-1">
                  <span className={`min-w-0 text-base font-semibold [overflow-wrap:anywhere] xl:text-2xl 2xl:text-3xl ${l.alerta ? 'text-red-600' : 'text-neutral-900'}`}>{l.valor}</span>
                  <ArrowRight className="h-4 w-4 shrink-0 text-neutral-300 lg:h-3 lg:w-3 xl:h-4 xl:w-4" aria-hidden />
                </button>
              </li>
            ))}
          </ul>

          {/* O ciclo de cada mês: cirurgias do mês, demonstrativo no mês seguinte, nota e pagamento */}
          {ciclos.length > 0 && (
            <section className="order-1 px-5 pb-2 pt-6 sm:px-8 lg:mt-6 lg:rounded-[2rem] lg:bg-white lg:p-6 lg:ring-1 lg:ring-black/[0.05]">
              <h2 className="flex items-center gap-1 text-base font-semibold">
                Por mês{' '}
                <Info>O hospital paga por mês: as cirurgias de um mês entram no demonstrativo que chega no fim do mês seguinte. Depois dele sai a nota, e o pagamento vem em seguida. Aqui você vê em que ponto cada mês está.</Info>
              </h2>
              <ul className="mt-3 space-y-2">
                {ciclos.map((c) => {
                  const [ano, m] = c.mes.split('-');
                  const nome = `${MESES_CURTOS[Number(m) - 1]} ${ano}`;
                  const parte = (n: number) => `${(n / c.cirurgias) * 100}%`;
                  const aberto = mesAberto === c.mes;
                  const doMes = aberto ? estado.cirurgias.filter((x) => x.data.slice(0, 7) === c.mes && cirurgiaRealizada(x, hoje)).sort((x, y) => x.data.localeCompare(y.data)) : [];
                  return (
                    <li key={c.mes}>
                      <button
                        type="button"
                        onClick={() => setMesAberto(aberto ? null : c.mes)}
                        aria-expanded={aberto}
                        className="group -mx-2 block w-[calc(100%+1rem)] rounded-2xl px-2 py-1.5 text-left transition hover:bg-neutral-100"
                      >
                        <div className="flex items-baseline justify-between gap-3 text-sm">
                          <span className="font-medium capitalize">{nome}</span>
                          <span className="flex items-center gap-1 text-neutral-500">
                            {c.cirurgias} {c.cirurgias === 1 ? 'cirurgia' : 'cirurgias'}
                            <ChevronDown className={`h-4 w-4 transition ${aberto ? 'rotate-180' : ''}`} aria-hidden />
                          </span>
                        </div>
                        <div className="mt-1.5 flex h-2 overflow-hidden rounded-full bg-neutral-200 transition group-hover:h-2.5" aria-hidden>
                          <span className="bg-emerald-500" style={{ width: parte(c.pagas) }} />
                          <span className="bg-medico" style={{ width: parte(c.noDemonstrativo - c.pagas) }} />
                          <span className="bg-red-500" style={{ width: parte(c.deFora) }} />
                        </div>
                        <p className="mt-1 text-xs text-neutral-500">
                          {[
                            c.pagas > 0 && `${c.pagas} ${c.pagas === 1 ? 'paga' : 'pagas'}`,
                            c.noDemonstrativo - c.pagas > 0 && `${c.noDemonstrativo - c.pagas} no demonstrativo`,
                            c.deFora > 0 && `${c.deFora} ${c.deFora === 1 ? 'ficou' : 'ficaram'} de fora`,
                            c.aguardando > 0 && `${c.aguardando} aguardando o demonstrativo, previsto até ${c.previsao.split('-').reverse().join('/')}`,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </button>
                      {aberto && (
                        <div className="mt-2 rounded-2xl bg-neutral-50 p-3 ring-1 ring-black/[0.05]">
                          <ul className="divide-y divide-neutral-200">
                            {doMes.map((x) => {
                              const sit = situacao(x, estado, hoje);
                              return (
                                <li key={x.id} className="flex items-center gap-3 py-2.5">
                                  <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${{ verde: 'bg-emerald-500', azul: 'bg-medico', amarelo: 'bg-amber-400', vermelho: 'bg-red-500', laranja: 'bg-orange-500', neutro: 'bg-neutral-300' }[sit.cor]}`} aria-hidden />
                                  <span className="min-w-0 flex-1">
                                    <span className="block truncate text-sm font-medium">{x.paciente}</span>
                                    <span className="block truncate text-xs text-neutral-500">
                                      {x.data.split('-').reverse().slice(0, 2).join('/')} · {estado.hospitais.find((h) => h.id === x.hospital_id)?.nome} · {sit.rotulo}
                                    </span>
                                  </span>
                                  <span className="shrink-0 text-sm font-semibold">{x.valor == null ? '' : dinheiro(x.valor)}</span>
                                </li>
                              );
                            })}
                          </ul>
                          <div className="mt-3 flex flex-wrap gap-2">
                            {c.deFora > 0 && (
                              <Botao onClick={() => irPara('pendencias')}>
                                <Send className="h-4 w-4" aria-hidden /> Cobrar {c.deFora === 1 ? 'a que ficou' : `as ${c.deFora} que ficaram`} de fora
                              </Botao>
                            )}
                            {c.noDemonstrativo - c.pagas > 0 && (
                              <Botao tipo="secundario" onClick={() => irPara('demonstrativos')}>
                                Ver as notas
                              </Botao>
                            )}
                            <Botao tipo="secundario" onClick={() => irPara('cirurgias')}>
                              Abrir em Cirurgias
                            </Botao>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </>
      )}

      <AutomationStatusCard automacao={estado.automacao} ocupado={automacaoOcupada} gerenciar={gerenciarAutomacao} verAutomacoes={() => irPara('automacoes')} />

      {semHospital ? (
        <div className="order-2 px-5 py-8 text-center sm:px-8 lg:mt-6 lg:rounded-[2rem] lg:bg-white lg:py-12 lg:ring-1 lg:ring-black/[0.05]">
          <p className="text-lg font-semibold">Comece pelos hospitais onde você opera</p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Botao onClick={() => irPara('cadastros')}>Cadastrar hospital</Botao>
            <Botao tipo="secundario" ocupado={carregando} onClick={carregarExemplo}>
              <Sparkles className="h-4 w-4" aria-hidden /> Ver com exemplo
            </Botao>
          </div>
        </div>
      ) : (
        <>
          {/* Atalhos: rolam de lado, de borda a borda, sem barra */}
          <ul data-tour="medico-atalhos" className="order-3 flex gap-1 overflow-x-auto px-3 py-5 [scrollbar-width:none] sm:px-6 lg:mt-6 lg:flex-wrap lg:justify-between lg:gap-y-5 lg:rounded-[2rem] lg:bg-white lg:px-6 lg:py-7 lg:ring-1 lg:ring-black/[0.05] [&::-webkit-scrollbar]:hidden">
            {atalhos.map(([rotulo, Icone, acao]) => (
              <li key={rotulo} className="shrink-0">
                <button type="button" onClick={acao} className="group flex w-[4.75rem] flex-col items-center gap-2 text-center text-xs font-medium text-neutral-800 lg:w-24 lg:text-sm">
                  <span className="grid h-16 w-16 place-items-center rounded-full bg-neutral-100 text-medico transition group-hover:bg-neutral-200 group-active:scale-95">
                    <Icone className="h-6 w-6" aria-hidden />
                  </span>
                  {rotulo}
                </button>
              </li>
            ))}
          </ul>

          {faltam.length > 0 && !estado.hospitais.some((h) => h.exemplo) && (
            <section className="order-4 mx-4 mt-2 rounded-[2rem] bg-medico/5 p-5 ring-1 ring-medico/15 sm:mx-6 lg:mx-0 lg:mt-6">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-base font-semibold">Primeiros passos</h2>
                <span className="text-xs font-medium text-neutral-500">
                  {passos.length - faltam.length} de {passos.length}
                </span>
              </div>
              <ol className="mt-3 space-y-1.5">
                {passos.map((p) => (
                  <li key={p.id}>
                    <button type="button" onClick={() => (p.destino === 'inicio' ? (window.location.href = '/area-medica/inicio') : irPara(p.destino))} disabled={p.feito} className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm ${p.feito ? 'text-neutral-400 line-through' : 'font-medium hover:bg-white'}`}>
                      <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-[11px] font-bold ${p.feito ? 'bg-emerald-500 text-white' : 'bg-white text-medico ring-1 ring-medico/30'}`}>{p.feito ? '✓' : passos.indexOf(p) + 1}</span>
                      <span className="flex-1">{p.titulo}</span>
                      {!p.feito && <ArrowRight className="h-4 w-4 text-neutral-400" aria-hidden />}
                    </button>
                  </li>
                ))}
              </ol>
              <a href="/area-medica/guia" className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-medico hover:underline">
                Ver o guia e o vídeo de como usar <ArrowRight className="h-4 w-4" aria-hidden />
              </a>
            </section>
          )}

          {/* Previsão do mês: o funil das notas em aberto, ponderado pela chance de cada etapa */}
          {(previsao.funil.length > 0 || previsao.recebido > 0) && (
            <section className="order-6 px-5 pb-2 pt-6 sm:px-8 lg:mt-6 lg:rounded-[2rem] lg:bg-white lg:p-6 lg:ring-1 lg:ring-black/[0.05]">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-1 text-base font-semibold">
                    Previsão do mês{' '}
                    <Info>O que já caiu na conta neste mês, mais o que deve cair até o fim dele. Cada nota em aberto entra com uma chance pela etapa em que está: nota enviada 90%, emitida 75%, pedida 60%, demonstrativo recebido 50%, cirurgia fora do demonstrativo 30%.</Info>
                  </h2>
                  <p className="mt-1 text-3xl font-semibold tracking-tight lg:text-4xl">{dinheiro(previsao.esperadoNoMes)}</p>
                  <p className="text-xs text-neutral-500">
                    {dinheiro(previsao.recebido)} já caiu · {dinheiro(previsao.ponderadoNoMes)} previsto até o fim do mês · {dinheiro(previsao.totalEmAberto)} em aberto no total
                  </p>
                </div>
                <div className="flex gap-2">
                  <Botao tipo="secundario" onClick={() => void copiarRelatorio()}>
                    <Copy className="h-4 w-4" aria-hidden /> Relatório da semana
                  </Botao>
                  <a
                    href={`https://wa.me/?text=${encodeURIComponent(relatorio)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-10 items-center gap-1.5 rounded-full bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700"
                  >
                    <MessageCircle className="h-4 w-4" aria-hidden /> WhatsApp
                  </a>
                </div>
              </div>
              {previsao.funil.length > 0 && (
                <ul className="mt-4 space-y-2" aria-label="Funil das notas em aberto">
                  {previsao.funil.map((f) => (
                    <li key={f.etapa} className="text-sm">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="font-medium">
                          {f.rotulo} <span className="text-neutral-500">· {f.notas}</span>
                        </span>
                        <span className="text-neutral-600">
                          {dinheiro(f.valor)} <span className="text-xs text-neutral-400">× {Math.round(f.chance * 100)}% = {dinheiro(f.ponderado)}</span>
                        </span>
                      </div>
                      <div className="mt-1 h-2 overflow-hidden rounded-full bg-neutral-200" aria-hidden>
                        <div className="h-full rounded-full bg-medico" style={{ width: `${previsao.totalEmAberto > 0 ? (f.valor / previsao.totalEmAberto) * 100 : 0}%`, opacity: 0.35 + f.chance * 0.65 }} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {previsao.ranking.length > 1 && (
                <ol className="mt-4 divide-y divide-neutral-200 border-t border-neutral-200 text-sm" aria-label="Por hospital">
                  {previsao.ranking.map((h, i) => (
                    <li key={h.hospital_id} className="flex items-center gap-3 py-2">
                      <span className="w-5 text-xs font-bold text-neutral-400">{i + 1}</span>
                      <span className="min-w-0 flex-1 truncate font-medium">{h.nome}</span>
                      <span className="text-neutral-600">{dinheiro(h.aReceber)}</span>
                      {h.pendentes > 0 && <span className="text-xs text-red-600">{h.pendentes} fora</span>}
                    </li>
                  ))}
                </ol>
              )}
            </section>
          )}
        </>
      )}
      </div>

      {/* O que fazer agora: logo abaixo dos atalhos no celular, coluna própria no computador */}
      <div className="order-3 lg:sticky lg:top-10 lg:space-y-6">
        <aside data-tour="medico-fazer" className="lg:rounded-[2rem] lg:bg-white lg:p-6 lg:ring-1 lg:ring-black/[0.05]">
          <h2 className="mb-4 hidden text-lg font-semibold lg:block">O que fazer agora</h2>
          {!semHospital && sinaisJsx}
          {!semHospital && fila.length === 0 && confirmar.length === 0 && <p className="hidden text-sm text-emerald-700 lg:block">Tudo em dia.</p>}
          {!semHospital && filaJsx}
        </aside>
        {/* Computador: o calendário ocupa a coluna da direita */}
        {!semHospital && (
          <div className="hidden lg:block lg:rounded-[2rem] lg:bg-white lg:p-6 lg:ring-1 lg:ring-black/[0.05]">
            <MiniCalendario estado={estado} hoje={hoje} abrirAgenda={() => irPara('agenda')} />
          </div>
        )}
      </div>
    </div>
  );
}
