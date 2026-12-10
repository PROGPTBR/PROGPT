'use client';

import { useMemo, useState } from 'react';
import { BellRing, Check, ChevronLeft, ChevronRight, Pencil, Plus, RotateCcw, Trash2, Undo2, X } from 'lucide-react';

import { cirurgiasDoDia, etapaDaCirurgia, mesVizinho, proximasCirurgias, semanasDoMes } from '@/lib/medico/agenda';
import { FUNCOES, type Cirurgia } from '@/lib/medico/types';
import { Botao, CAMPO, CARTAO, dataBr, Janela, ROTULO, Selo, TD, TH, type PropsDaAba } from './ui';

const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
const DIAS = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];
const ETAPAS_AGENDA = {
  agendada: { rotulo: 'Agendada', cor: 'azul' },
  a_confirmar: { rotulo: 'Aguardando confirmação', cor: 'amarelo' },
  realizada: { rotulo: 'Realizada', cor: 'verde' },
  cancelada: { rotulo: 'Cancelada', cor: 'neutro' },
} as const;

export function Agenda({ estado, hoje, enviar, recarregar }: PropsDaAba) {
  const [mes, setMes] = useState(hoje.slice(0, 7));
  const [dia, setDia] = useState(hoje);
  const [agendar, setAgendar] = useState(false);
  const [editar, setEditar] = useState<Cirurgia | null>(null);
  const semanas = useMemo(() => semanasDoMes(mes), [mes]);
  const porDia = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of estado.cirurgias) if (!c.cancelada_em) m.set(c.data, (m.get(c.data) ?? 0) + 1);
    return m;
  }, [estado.cirurgias]);
  const doDia = cirurgiasDoDia(estado.cirurgias, dia);
  const ativasNoDia = porDia.get(dia) ?? 0;
  const proximas = proximasCirurgias(estado.cirurgias, hoje);
  const nomeHospital = (id: string) => estado.hospitais.find((h) => h.id === id)?.nome ?? '';
  const [ano, m] = mes.split('-').map(Number) as [number, number];
  const lembretesConfigurados = estado.integracoes.whatsapp_agenda && estado.config.lembretes_agenda && !!estado.config.whatsapp_numero.trim();

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,26rem)_1fr]">
      <section className={`${CARTAO} min-w-0`}>
        <div className="mb-3 flex items-center justify-between">
          <button type="button" onClick={() => setMes(mesVizinho(mes, -1))} aria-label="Mês anterior" className="rounded-full p-2 hover:bg-muted">
            <ChevronLeft className="h-5 w-5" aria-hidden />
          </button>
          <h2 className="text-base font-semibold">
            {MESES[m - 1]} de {ano}
          </h2>
          <button type="button" onClick={() => setMes(mesVizinho(mes, 1))} aria-label="Próximo mês" className="rounded-full p-2 hover:bg-muted">
            <ChevronRight className="h-5 w-5" aria-hidden />
          </button>
        </div>
        <div className="grid grid-cols-7 text-center text-[11px] font-medium text-muted-foreground" aria-hidden>
          {DIAS.map((d, i) => (
            <span key={i} className="py-1">
              {d}
            </span>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-y-1">
          {semanas.flat().map((d, i) => {
            if (!d) return <span key={i} />;
            const n = porDia.get(d) ?? 0;
            const escolhido = d === dia;
            return (
              <button
                key={d}
                type="button"
                onClick={() => setDia(d)}
                aria-pressed={escolhido}
                aria-label={`${dataBr(d)}${n > 0 ? `, ${n} ${n === 1 ? 'cirurgia' : 'cirurgias'}` : ''}`}
                className="group flex flex-col items-center py-0.5"
              >
                <span
                  className={`grid h-10 w-10 place-items-center rounded-full text-sm transition ${
                    escolhido ? 'bg-medico font-semibold text-white' : d === hoje ? 'font-semibold text-medico ring-1 ring-medico/40' : 'group-hover:bg-muted'
                  }`}
                >
                  {Number(d.slice(8))}
                </span>
                <span className={`mt-0.5 h-1.5 w-1.5 rounded-full ${n > 0 ? (d >= hoje ? 'bg-medico-claro' : 'bg-muted-foreground/40') : ''}`} aria-hidden />
              </button>
            );
          })}
        </div>
        <p className="mt-4 flex items-start gap-2 rounded-xl bg-medico/5 px-3 py-2 text-xs text-muted-foreground">
          <BellRing className="mt-0.5 h-4 w-4 shrink-0 text-medico" aria-hidden />
          {lembretesConfigurados
            ? 'Lembretes da agenda pelo WhatsApp estão configurados.'
            : 'Lembretes automáticos da agenda pelo WhatsApp estão indisponíveis ou desativados.'}
        </p>
      </section>

      <section className={`${CARTAO} min-w-0`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">
            {dia === hoje ? 'Hoje' : dataBr(dia)} <span className="font-normal text-muted-foreground">· {ativasNoDia === 0 ? 'nada marcado' : `${ativasNoDia} ${ativasNoDia === 1 ? 'cirurgia' : 'cirurgias'}`}</span>
          </h2>
          <Botao desabilitado={estado.hospitais.length === 0} onClick={() => setAgendar(true)}>
            <Plus className="h-4 w-4" aria-hidden /> Marcar cirurgia
          </Botao>
        </div>
        {estado.hospitais.length === 0 && <p className="mt-2 text-sm text-muted-foreground">Cadastre um hospital em Cadastros para marcar cirurgias.</p>}
        <ul className="mt-3 space-y-2">
          {doDia.map((c) => {
            const { cor, rotulo } = ETAPAS_AGENDA[etapaDaCirurgia(c, hoje)];
            return (
              <li key={c.id} className="flex flex-wrap items-center gap-3 rounded-2xl border border-border p-3">
                <span className="grid h-12 w-14 shrink-0 place-items-center rounded-xl bg-medico/10 text-sm font-semibold text-medico">{c.hora || '--:--'}</span>
                <span className="min-w-0 flex-1 text-sm">
                  <span className="block truncate font-medium">{c.procedimento || 'Cirurgia'}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {nomeHospital(c.hospital_id)} · {c.paciente}
                    {c.funcao && ` · ${c.funcao}`}
                  </span>
                </span>
                <Selo cor={cor}>{rotulo}</Selo>
                <AcoesCirurgia cirurgia={c} hoje={hoje} enviar={enviar} editar={setEditar} recarregar={recarregar} />
              </li>
            );
          })}
        </ul>
      </section>

      <section className={`${CARTAO} min-w-0 lg:col-span-2`}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold">Próximas cirurgias</h2>
            <p className="mt-1 text-sm text-muted-foreground">Acompanhe e gerencie suas próximas cirurgias.</p>
          </div>
          <Selo cor="azul">{proximas.length} {proximas.length === 1 ? 'cirurgia agendada' : 'cirurgias agendadas'}</Selo>
        </div>
        {proximas.length === 0 ? <p className="mt-4 text-sm text-muted-foreground">Nenhuma cirurgia futura agendada</p> : (
          <div className="mt-4 overflow-x-auto rounded-xl border border-border" role="region" aria-label="Próximas cirurgias" tabIndex={0}>
            <table className="w-full min-w-[47rem] text-sm">
              <thead className="bg-muted/50 text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                <tr>{['Data', 'Horário', 'Paciente', 'Procedimento', 'Hospital', 'Convênio', 'Situação', 'Ações'].map((coluna) => <th key={coluna} scope="col" className={TH}>{coluna}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-border">
                {proximas.map((c) => (
                  <tr key={c.id}>
                    <td className={`${TD} whitespace-nowrap`}>{dataBr(c.data)}</td>
                    <td className={TD}>{c.hora || '—'}</td>
                    <td className={`${TD} font-medium`}>{c.paciente}</td>
                    <td className={TD}>{c.procedimento || '—'}</td>
                    <td className={TD}>{nomeHospital(c.hospital_id)}</td>
                    <td className={TD}>{c.convenio || '—'}</td>
                    <td className={TD}><Selo cor="azul">Agendada</Selo></td>
                    <td className={TD}><AcoesCirurgia cirurgia={c} hoje={hoje} enviar={enviar} editar={setEditar} recarregar={recarregar} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {(agendar || editar) && <EditorAgenda estado={estado} dia={dia} enviar={enviar} cirurgia={editar ?? undefined} onFechar={() => { setAgendar(false); setEditar(null); }} />}
    </div>
  );
}

const ACOES_AGENDA = {
  confirmar: { rotulo: 'Confirmar realização', texto: 'Confirme somente se a cirurgia aconteceu. Ela ficará disponível para conciliação.', sucesso: 'Realização confirmada.', Icone: Check },
  reativar: { rotulo: 'Reativar cirurgia', texto: 'A cirurgia volta à Agenda com a data atual do registro e permanece pendente de confirmação.', sucesso: 'Cirurgia reativada.', Icone: RotateCcw },
  desfazer_confirmacao: { rotulo: 'Desfazer confirmação', texto: 'A cirurgia voltará a aguardar confirmação e será retirada dos procedimentos realizados.', sucesso: 'Confirmação desfeita.', Icone: Undo2 },
  cancelar: { rotulo: 'Cancelar cirurgia', texto: 'O agendamento será cancelado e o histórico será mantido.', sucesso: 'Cirurgia cancelada.', Icone: X },
  excluir: { rotulo: 'Excluir cirurgia', texto: 'A cirurgia e seu histórico de agendamento serão removidos definitivamente.', sucesso: 'Cirurgia excluída.', Icone: Trash2 },
} as const;
type AcaoAgenda = keyof typeof ACOES_AGENDA;

export function AcoesCirurgia({ cirurgia: c, hoje, enviar, editar, recarregar, cadastro = false }: Pick<PropsDaAba, 'hoje' | 'enviar' | 'recarregar'> & { cirurgia: Cirurgia; editar: (c: Cirurgia) => void; cadastro?: boolean }) {
  const [ocupado, setOcupado] = useState(false);
  const [acao, setAcao] = useState<AcaoAgenda | null>(null);
  const semVinculo = c.origem === 'manual' && !c.demonstrativo_id && !c.cobrada_em && !c.cobrancas.length;
  const podeEditarAgenda = c.confirmar && semVinculo;
  const podeEditar = cadastro ? !c.exemplo : podeEditarAgenda;
  const acoes: AcaoAgenda[] = [];
  if (c.confirmar && !c.cancelada_em && c.data <= hoje) acoes.push('confirmar');
  if (podeEditarAgenda) acoes.push(c.cancelada_em ? 'reativar' : 'cancelar', 'excluir');
  if (!c.confirmar && c.confirmada_na_agenda && semVinculo) acoes.push('desfazer_confirmacao');
  if (!acoes.length && !podeEditar) return null;
  const botao = 'rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50';
  const alterar = async (escolhida: AcaoAgenda) => {
    setOcupado(true);
    try {
      const revisao_agenda = c.revisao_agenda ?? 0;
      const resposta = await enviar(escolhida === 'excluir' ? 'DELETE' : 'PATCH', `/cirurgias/${c.id}`,
        escolhida === 'excluir' ? { revisao_agenda } : { acao: escolhida, revisao_agenda }, ACOES_AGENDA[escolhida].sucesso);
      if (!resposta) await recarregar();
      setAcao(null);
    } finally { setOcupado(false); }
  };
  return (
    <div className="flex shrink-0 items-center justify-end gap-0.5">
      {podeEditar && <button type="button" disabled={ocupado} className={botao} title={c.cancelada_em && !cadastro ? 'Remarcar' : 'Editar'} aria-label={`${c.cancelada_em && !cadastro ? 'Remarcar' : 'Editar'} cirurgia de ${c.paciente}`} onClick={() => editar(c)}><Pencil className="h-4 w-4" aria-hidden /></button>}
      {acoes.map((opcao) => {
        const { rotulo, Icone } = ACOES_AGENDA[opcao];
        return <button key={opcao} type="button" disabled={ocupado} className={botao} title={rotulo} aria-label={`${rotulo} de ${c.paciente}`}
          onClick={() => setAcao(opcao)}><Icone className="h-4 w-4" aria-hidden /></button>;
      })}
      {acao && <Janela titulo={ACOES_AGENDA[acao].rotulo} onFechar={() => { if (!ocupado) setAcao(null); }}>
        <p className="text-sm">{c.paciente} · {dataBr(c.data)}</p>
        <p className="mt-2 text-sm text-muted-foreground">{ACOES_AGENDA[acao].texto}</p>
        <div className="mt-4 flex justify-end gap-2">
          <Botao tipo="secundario" desabilitado={ocupado} onClick={() => setAcao(null)}>Voltar</Botao>
          <Botao ocupado={ocupado} onClick={() => void alterar(acao)}>{ACOES_AGENDA[acao].rotulo}</Botao>
        </div>
      </Janela>}
    </div>
  );
}

export function EditorAgenda({ estado, dia, enviar, onFechar, cirurgia }: Pick<PropsDaAba, 'estado' | 'enviar'> & { dia: string; onFechar: () => void; cirurgia?: Cirurgia }) {
  const [f, setF] = useState({
    hospital_id: cirurgia?.hospital_id ?? estado.hospitais[0]?.id ?? '', data: cirurgia?.data ?? dia,
    hora: cirurgia?.hora ?? '08:00', paciente: cirurgia?.paciente ?? '', procedimento: cirurgia?.procedimento ?? '',
    convenio: cirurgia?.convenio ?? '', funcao: cirurgia?.funcao ?? '',
  });
  const [salvando, setSalvando] = useState(false);
  const campo = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  async function salvar() {
    setSalvando(true);
    const ok = cirurgia
      ? await enviar('PATCH', `/cirurgias/${cirurgia.id}`, { ...f, acao: 'editar', revisao_agenda: cirurgia.revisao_agenda ?? 0 }, 'Agenda atualizada.')
      : await enviar('POST', '/cirurgias', { cirurgias: [{ ...f, valor: null, origem: 'manual', confirmar: true }] }, 'Cirurgia marcada.');
    setSalvando(false);
    if (ok) onFechar();
  }

  return (
    <Janela titulo={cirurgia?.cancelada_em ? 'Remarcar cirurgia' : cirurgia ? 'Editar cirurgia' : 'Marcar cirurgia'} onFechar={onFechar}>
      <div className="grid gap-3 text-sm sm:grid-cols-2">
        <label>
          <span className={ROTULO}>Data</span>
          <input type="date" value={f.data} onChange={campo('data')} className={CAMPO} />
        </label>
        <label>
          <span className={ROTULO}>Hora</span>
          <input type="time" value={f.hora} onChange={campo('hora')} className={CAMPO} />
        </label>
        <label className="sm:col-span-2">
          <span className={ROTULO}>Hospital</span>
          <select value={f.hospital_id} onChange={campo('hospital_id')} className={CAMPO}>
            {estado.hospitais.map((h) => (
              <option key={h.id} value={h.id}>
                {h.nome}
              </option>
            ))}
          </select>
        </label>
        <label className="sm:col-span-2">
          <span className={ROTULO}>Paciente (nome como está no hospital)</span>
          <input value={f.paciente} onChange={campo('paciente')} className={CAMPO} />
        </label>
        <label className="sm:col-span-2">
          <span className={ROTULO}>Procedimento</span>
          <input value={f.procedimento} onChange={campo('procedimento')} className={CAMPO} />
        </label>
        <label>
          <span className={ROTULO}>Convênio e plano</span>
          <input value={f.convenio} onChange={campo('convenio')} className={CAMPO} />
        </label>
        <label>
          <span className={ROTULO}>Sua função</span>
          <select value={f.funcao} onChange={campo('funcao')} className={CAMPO}>
            <option value="">Não informar</option>
            {FUNCOES.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
        <div className="flex justify-end sm:col-span-2">
          <Botao ocupado={salvando} desabilitado={!f.hospital_id || !f.data || !f.paciente.trim()} onClick={salvar}>
            {cirurgia ? 'Salvar' : 'Marcar'}
          </Botao>
        </div>
      </div>
    </Janela>
  );
}

/** Calendário compacto para a tela inicial: clicou no dia, abre as cirurgias dele. */
export function MiniCalendario({ estado, hoje, abrirAgenda }: Pick<PropsDaAba, 'estado' | 'hoje'> & { abrirAgenda: () => void }) {
  const [mes, setMes] = useState(hoje.slice(0, 7));
  const [dia, setDia] = useState(hoje);
  const semanas = useMemo(() => semanasDoMes(mes), [mes]);
  const porDia = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of estado.cirurgias) if (!c.cancelada_em) m.set(c.data, (m.get(c.data) ?? 0) + 1);
    return m;
  }, [estado.cirurgias]);
  const doDia = cirurgiasDoDia(estado.cirurgias, dia).filter((c) => !c.cancelada_em);
  const nomeHospital = (id: string) => estado.hospitais.find((h) => h.id === id)?.nome ?? '';
  const [ano, m] = mes.split('-').map(Number) as [number, number];

  return (
    <section>
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-lg font-semibold">
          {MESES[m - 1]} <span className="font-normal text-neutral-400">{ano}</span>
        </h2>
        <span className="flex">
          <button type="button" onClick={() => setMes(mesVizinho(mes, -1))} aria-label="Mês anterior" className="rounded-full p-1.5 hover:bg-neutral-100">
            <ChevronLeft className="h-5 w-5" aria-hidden />
          </button>
          <button type="button" onClick={() => setMes(mesVizinho(mes, 1))} aria-label="Próximo mês" className="rounded-full p-1.5 hover:bg-neutral-100">
            <ChevronRight className="h-5 w-5" aria-hidden />
          </button>
        </span>
      </div>
      <div className="grid grid-cols-7 text-center text-[11px] font-medium text-neutral-400" aria-hidden>
        {DIAS.map((d, i) => (
          <span key={i} className="py-1">
            {d}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {semanas.flat().map((d, i) => {
          if (!d) return <span key={i} />;
          const n = porDia.get(d) ?? 0;
          const escolhido = d === dia;
          return (
            <button key={d} type="button" onClick={() => setDia(d)} aria-pressed={escolhido} aria-label={`${dataBr(d)}${n > 0 ? `, ${n} ${n === 1 ? 'cirurgia' : 'cirurgias'}` : ''}`} className="group flex flex-col items-center py-0.5">
              <span className={`grid h-9 w-9 place-items-center rounded-full text-sm transition ${escolhido ? 'bg-medico font-semibold text-white' : d === hoje ? 'font-semibold text-medico ring-1 ring-medico/40' : 'group-hover:bg-neutral-100'}`}>
                {Number(d.slice(8))}
              </span>
              <span className={`mt-0.5 h-1.5 w-1.5 rounded-full ${n > 0 ? (d >= hoje ? 'bg-medico-claro' : 'bg-neutral-300') : ''}`} aria-hidden />
            </button>
          );
        })}
      </div>
      <div className="mt-3 border-t border-neutral-200 pt-3">
        <p className="text-sm font-medium">
          {dia === hoje ? 'Hoje' : dataBr(dia)} <span className="font-normal text-neutral-500">· {doDia.length === 0 ? 'nada marcado' : `${doDia.length} ${doDia.length === 1 ? 'cirurgia' : 'cirurgias'}`}</span>
        </p>
        <ul className="mt-2 space-y-1.5">
          {doDia.slice(0, 4).map((c) => (
            <li key={c.id} className="flex items-center gap-2.5 rounded-xl bg-neutral-100 px-3 py-2 text-sm">
              <span className="w-11 shrink-0 font-semibold text-medico">{c.hora || '--:--'}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{c.procedimento || 'Cirurgia'}</span>
                <span className="block truncate text-xs text-neutral-500">{nomeHospital(c.hospital_id)}</span>
              </span>
            </li>
          ))}
        </ul>
        <button type="button" onClick={abrirAgenda} className="mt-3 text-sm font-semibold text-medico hover:underline">
          Abrir a agenda
        </button>
      </div>
    </section>
  );
}
