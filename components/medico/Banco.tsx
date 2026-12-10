'use client';

import { useEffect, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, Banknote, FileUp, Landmark } from 'lucide-react';
import { toast } from 'sonner';

import { etapaDe, saldoDaNota } from '@/lib/medico/conciliacao';
import { sugerirPagamentos } from '@/lib/medico/extrato';
import type { EstadoMedico, MovimentoBanco } from '@/lib/medico/types';
import { Botao, Passos, brl, CAMPO, CARTAO, chamar, dataBr, Janela, ROTULO, Selo, type PropsDaAba, lerNumero } from './ui';

// Banco (sub-projeto 102): a conta do BTG ligada, o que entrou e o que saiu, e
// os créditos que pagam as notas em aberto. Sem a ligação direta, o médico
// confere pelo arquivo do extrato.

function diaDe(iso: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
}

function cnpjFormatado(c: string): string {
  return c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
}

function quemPaga(estado: EstadoMedico, demonstrativoId: string): string {
  const d = estado.demonstrativos.find((x) => x.id === demonstrativoId);
  if (!d) return '';
  const nome = d.tipo === 'direto' ? d.pagador_nome : (estado.hospitais.find((h) => h.id === d.hospital_id)?.nome ?? '');
  return `${nome}${d.nota_numero ? `, nota ${d.nota_numero}` : ''}`;
}

const PASSOS_BTG = [
  { titulo: 'Digite o CNPJ da conta e clique em Conectar BTG', children: <p>É o CNPJ da conta PJ que recebe dos hospitais.</p> },
  {
    titulo: 'Entre com o login do BTG Empresas',
    children: <p>Abre a página do próprio BTG. Use o login de quem é administrador da conta. A senha fica com o banco; o sistema não vê.</p>,
  },
  {
    titulo: 'Autorize a leitura da conta',
    children: <p>Se o banco pedir, confirme no aplicativo do BTG no celular. A permissão é só para ler o extrato e receber o aviso de cada crédito: o sistema não faz pagamento nem transferência.</p>,
  },
  { titulo: 'Pronto', children: <p>Você volta para cá com a conta Ligada. Os créditos ficam disponíveis para conferência.</p> },
];

/** Antes de ligar: o que ter à mão. */
function Requisitos() {
  return (
    <div className="mt-3 rounded-2xl bg-neutral-50 p-3 text-sm ring-1 ring-black/[0.05]">
      <p className="font-medium text-neutral-900">Tenha à mão</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-neutral-600">
        <li>O CNPJ da conta PJ que recebe dos hospitais.</li>
        <li>O login do BTG Empresas de quem é administrador da conta.</li>
        <li>O celular com o aplicativo do BTG, caso o banco peça confirmação.</li>
      </ul>
    </div>
  );
}

/** O que fazer se a ligação não completar. Instrução, não erro. */
function SeNaoDerCerto() {
  return (
    <details className="mt-3 text-sm text-neutral-600">
      <summary className="cursor-pointer font-medium text-neutral-900">A conta não ficou Ligada?</summary>
      <ul className="mt-1 list-disc space-y-1 pl-5">
        <li>Clique em Conectar BTG de novo: a autorização vale por 15 minutos depois do clique.</li>
        <li>Confira se o CNPJ digitado é o da conta em que você entrou no BTG.</li>
        <li>Se o BTG não mostrar a tela de autorização, entre com o login do administrador da conta.</li>
        <li>Continuou sem ligar? Fale com a 2B Supply pelo botão de ajuda. Enquanto isso, confira os pagamentos pelo extrato, aqui embaixo.</li>
      </ul>
    </details>
  );
}

/** Como baixar o extrato para conferir pelo arquivo. */
export function Banco({ estado, hoje, enviar, recarregar }: PropsDaAba) {
  const { conta, movimentos, integracoes } = estado;
  const [cnpj, setCnpj] = useState('');
  const [indo, setIndo] = useState(false);
  const [registrar, setRegistrar] = useState(false);
  const mes = hoje.slice(0, 7);
  const doMes = movimentos.filter((m) => !m.manual_estornado_em && diaDe(m.data).startsWith(mes));
  const entrou = doMes.filter((m) => m.sentido === 'entrada').reduce((s, m) => s + m.valor, 0);
  const saiu = doMes.filter((m) => m.sentido === 'saida').reduce((s, m) => s + m.valor, 0);

  async function conectar() {
    setIndo(true);
    const r = await chamar<{ url: string }>('GET', `/btg/conectar?cnpj=${encodeURIComponent(cnpj)}`);
    if (!r.ok) {
      setIndo(false);
      return void toast.error(r.mensagem);
    }
    window.location.href = r.dados.url;
  }

  return (
    <div className="space-y-5">
      <section className={CARTAO}>
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Landmark className="h-5 w-5 text-medico" aria-hidden /> Conta no BTG Empresas
        </h2>
        {conta ? (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-3 text-sm">
            <p>
              {conta.erro ? <Selo cor="vermelho">Precisa conectar de novo</Selo> : <Selo cor="verde">Ligada</Selo>} <span className="ml-1">CNPJ {cnpjFormatado(conta.cnpj)}</span>
              <span className="text-muted-foreground"> · desde {dataBr(diaDe(conta.conectado_em))}</span>
              {conta.erro && <span className="mt-1 block text-amber-800">O banco pediu uma nova autorização (acontece se a conta ficar muitos dias sem renovar). Clique em Desligar e conecte de novo: leva 1 minuto.</span>}
            </p>
            <Botao
              tipo="secundario"
              onClick={() => {
                if (window.confirm('Desligar a conta do BTG? Os movimentos já registrados continuam aqui.')) void enviar('DELETE', '/btg', undefined, 'Conta desligada.');
              }}
            >
              Desligar
            </Botao>
          </div>
        ) : !integracoes.btg ? (
          <div className="mt-2 text-sm text-muted-foreground">
            <p>
              <Selo cor="amarelo">Homologação pendente</Selo> A integração foi desenvolvida e depende de configuração e validação com o BTG.
            </p>
            <Requisitos />
            <Passos itens={PASSOS_BTG} />
            <p className="mt-3">Você não precisa fazer nada agora: a 2B Supply avisa quando liberar. Enquanto isso, confira os pagamentos pelo arquivo do extrato, logo abaixo.</p>
          </div>
        ) : (
          <div className="mt-2 text-sm">
            <p className="text-muted-foreground">
              Você entra com o seu login do BTG e autoriza a <strong>leitura</strong> da conta. O sistema passa a receber avisos de créditos e débitos para conferência. Ele não movimenta a conta e não vê a sua senha.
            </p>
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <label>
                <span className={ROTULO}>CNPJ da conta no BTG</span>
                <input value={cnpj} onChange={(e) => setCnpj(e.target.value)} placeholder="00.000.000/0000-00" inputMode="numeric" className={`${CAMPO} !w-56`} />
              </label>
              <Botao ocupado={indo} desabilitado={cnpj.replace(/\D/g, '').length !== 14} onClick={conectar}>
                Conectar BTG
              </Botao>
            </div>
            <Requisitos />
            <div className="text-muted-foreground">
              <Passos itens={PASSOS_BTG} />
            </div>
            <SeNaoDerCerto />
          </div>
        )}
      </section>

      {(conta || movimentos.length > 0) && (
        <div className="grid gap-3 sm:grid-cols-3">
          {[{ rotulo: 'Entrou neste mês', valor: entrou, Icone: ArrowDownLeft },
            { rotulo: 'Saiu neste mês', valor: saiu, Icone: ArrowUpRight },
            { rotulo: 'Resultado do mês', valor: entrou - saiu, Icone: Banknote }].map(({ rotulo, valor, Icone }) => (
            <div key={rotulo} className={CARTAO}>
              <p className="flex items-center gap-2 text-sm"><Icone className="h-4 w-4" />{rotulo}</p>
              <p className="mt-1 text-xl font-semibold">{brl(valor)}</p>
            </div>
          ))}
        </div>
      )}
      <Extratos recarregar={recarregar} />
      <section className={CARTAO}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Movimentos recentes</h2>
          <Botao onClick={() => setRegistrar(true)}><Banknote className="h-4 w-4" aria-hidden /> Registrar pagamento recebido</Botao>
        </div>
        {movimentos.length === 0 && <p className="mt-2 text-sm">Nenhum movimento registrado.</p>}
        <div className="mt-2 divide-y">
          {movimentos.map((movimento) => (
            <Movimento key={movimento.id} movimento={movimento} estado={estado} hoje={hoje} enviar={enviar} recarregar={recarregar} />
          ))}
        </div>
      </section>
      {registrar && <FormularioPagamento estado={estado} hoje={hoje} recarregar={recarregar} fechar={() => setRegistrar(false)} />}
    </div>
  );
}

type CorrecaoPagamento = { movimento: MovimentoBanco; notaId: string };

function FormularioPagamento({ estado, hoje, recarregar, fechar, correcao }: Pick<PropsDaAba, 'estado' | 'hoje' | 'recarregar'> & { fechar: () => void; correcao?: CorrecaoPagamento }) {
  const original = estado.demonstrativos.find((d) => d.id === correcao?.notaId);
  const [hospital, setHospital] = useState(original?.hospital_id ?? '');
  const [nota, setNota] = useState(original?.id ?? '');
  const [dia, setDia] = useState(correcao ? diaDe(correcao.movimento.data) : hoje);
  const [valor, setValor] = useState(correcao ? String(correcao.movimento.valor) : '');
  const [observacao, setObservacao] = useState(correcao?.movimento.descricao ?? '');
  const [motivo, setMotivo] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [coincidencia, setCoincidencia] = useState<string | null>(null);
  const [distinto, setDistinto] = useState(false);
  const [requisicao] = useState(() => crypto.randomUUID());
  const saldo = (d: EstadoMedico['demonstrativos'][number]) => saldoDaNota(d) + (d.id === correcao?.notaId ? correcao.movimento.valor : 0);
  const notas = estado.demonstrativos.filter((d) => d.hospital_id === hospital && d.tipo === 'hospital' && !d.exemplo &&
    d.nota_numero && d.nota_emitida_em && d.nota_emitida_em <= dia && saldo(d) > 0 && !(d.pago_em && d.valor_pago === null));
  const selecionada = notas.find((d) => d.id === nota);
  const total = lerNumero(valor);
  const valido = selecionada && total !== null && total > 0 && total <= saldo(selecionada) && (!correcao || motivo.trim().length >= 3) && (!coincidencia || distinto);
  const limparConferencia = () => { setCoincidencia(null); setDistinto(false); };
  return <Janela titulo={correcao ? 'Corrigir pagamento recebido' : 'Registrar pagamento recebido'} onFechar={() => { if (!ocupado) fechar(); }}>
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={async (e) => {
      e.preventDefault();
      if (!valido || ocupado) return;
      setOcupado(true);
      try {
        const r = await chamar('POST', '/banco', {
          acao: correcao ? 'corrigir_pagamento' : 'registrar_pagamento', requisicao, hospital_id: hospital, nota_id: nota,
          data: dia, valor: total, observacao, confirmar_distinto: distinto, ...(correcao ? { anterior: correcao.movimento.id, motivo } : {}),
        });
        if (!r.ok) {
          if (r.codigo === 'conferir_pagamento') { setCoincidencia(r.mensagem); setDistinto(false); }
          else toast.error(r.mensagem);
          return;
        }
        await recarregar();
        toast.success(correcao ? 'Pagamento corrigido. O registro anterior consta como estornado.' : 'Pagamento registrado.');
        fechar();
      } finally { setOcupado(false); }
    }}>
      <label><span className={ROTULO}>Hospital</span><select className={CAMPO} required value={hospital} onChange={(e) => { setHospital(e.target.value); setNota(''); limparConferencia(); }}>
        <option value="">Selecione</option>{estado.hospitais.filter((h) => !h.exemplo).map((h) => <option key={h.id} value={h.id}>{h.nome}</option>)}
      </select></label>
      <label><span className={ROTULO}>Nota fiscal</span><select className={CAMPO} required value={nota} onChange={(e) => { setNota(e.target.value); limparConferencia(); }}>
        <option value="">{hospital && !notas.length ? 'Nenhuma nota disponível' : 'Selecione'}</option>
        {notas.map((d) => <option key={d.id} value={d.id}>{d.nota_numero} · {brl(saldo(d))}</option>)}
      </select></label>
      <label><span className={ROTULO}>Data do recebimento</span><input className={CAMPO} required type="date" max={hoje} value={dia} onChange={(e) => { setDia(e.target.value); limparConferencia(); }} /></label>
      <label><span className={ROTULO}>Valor recebido (R$)</span><input className={CAMPO} required inputMode="decimal" value={valor} onChange={(e) => { setValor(e.target.value); limparConferencia(); }} /></label>
      <label className="sm:col-span-2"><span className={ROTULO}>Observação (opcional)</span><textarea className={CAMPO} maxLength={500} value={observacao} onChange={(e) => setObservacao(e.target.value)} /></label>
      {correcao && <label className="sm:col-span-2"><span className={ROTULO}>Motivo da correção</span><textarea className={CAMPO} required minLength={3} maxLength={500} value={motivo} onChange={(e) => setMotivo(e.target.value)} /></label>}
      {coincidencia && <div className="rounded-lg border border-amber-400 p-3 text-sm sm:col-span-2">
        <p role="alert">{coincidencia}</p>
        <label className="mt-2 block"><input type="checkbox" checked={distinto} onChange={(e) => setDistinto(e.target.checked)} /> Conferi que se trata de outro crédito.</label>
      </div>}
      <p className="text-sm text-muted-foreground sm:col-span-2">Este registro atualiza o saldo da nota selecionada. A cobertura bancária é conferida separadamente.</p>
      <div className="flex justify-end gap-2 sm:col-span-2"><Botao tipo="secundario" desabilitado={ocupado} onClick={fechar}>Voltar</Botao>
        <button type="submit" disabled={!valido || ocupado} className="rounded-xl bg-medico px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{correcao ? 'Salvar correção' : 'Registrar pagamento'}</button>
      </div>
    </form>
  </Janela>;
}

type Importacoes = {
  ultimoDia: string | null;
  historico: { id: string; origem: string; ultimo_dia: string; novos: number; total: number; cobertura_inicio?: string; cobertura_fim?: string; versao: number; versao_cobertura: number | null }[];
};

type CoincidenciaExtrato = {
  chave: string; data: string; valor: number; descricao: string;
  candidatos: { id: string; observacao: string; nota: string; hospital: string }[];
};

function Extratos({ recarregar }: Pick<PropsDaAba, 'recarregar'>) {
  const [extratos, setExtratos] = useState<Importacoes | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [periodo, setPeriodo] = useState({ inicio: '', fim: '', importacao: '', conferida: false });
  const [conferencia, setConferencia] = useState<{ arquivo: File; linhas: CoincidenciaExtrato[] } | null>(null);
  const [escolhas, setEscolhas] = useState<Record<string, string>>({});

  async function carregar() {
    const r = await chamar<Importacoes>('GET', '/banco');
    if (r.ok) setExtratos(r.dados);
    else toast.error(r.mensagem);
  }

  useEffect(() => { void carregar(); }, []);

  async function importar(arquivo?: File, linhas?: CoincidenciaExtrato[]) {
    if (!arquivo) return;
    setOcupado(true);
    try {
      const form = new FormData();
      form.set('arquivo', arquivo);
      if (linhas) form.set('conferencia', JSON.stringify(linhas.map((linha) => ({
        chave: linha.chave, pagamento_id: escolhas[linha.chave] === 'distinto' ? null : escolhas[linha.chave],
        distinto: escolhas[linha.chave] === 'distinto', candidatos: linha.candidatos.map(({ id }) => id),
      }))));
      const r = await chamar<{ novos: number } | { conferencia: CoincidenciaExtrato[] }>('POST', '/banco', form);
      if (!r.ok) return void toast.error(r.mensagem);
      if ('conferencia' in r.dados) {
        setConferencia(r.dados.conferencia.length ? { arquivo, linhas: r.dados.conferencia } : null);
        setEscolhas({});
        if (!r.dados.conferencia.length) toast.error('O histórico mudou. Selecione o extrato novamente.');
        return;
      }
      setConferencia(null);
      toast.success(`${r.dados.novos} movimento(s) novo(s).`);
      await Promise.all([carregar(), recarregar()]);
    } finally {
      setOcupado(false);
    }
  }

  return (
    <section className={CARTAO}>
      <h2 className="font-semibold">Conferir pelo arquivo do extrato</h2>
      <p className="mt-2 text-sm">Importe um OFX em reais com FITID ou um CSV no formato conta;id;data;valor;descricao (data AAAA-MM-DD). Os lançamentos ficam disponíveis para conferência.</p>
      <p className="mt-1 text-sm">Último lançamento nos extratos importados: {dataBr(extratos?.ultimoDia)}. A data não comprova cobertura contínua da conta.</p>
      <label className="mt-3 inline-flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm">
        <FileUp className="h-4 w-4" /> Conferir extrato
        <input type="file" accept=".ofx,.csv" disabled={ocupado} className="sr-only" onChange={(e) => {
          const arquivo = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          void importar(arquivo);
        }} />
      </label>
      {conferencia && <Janela titulo="Conferir créditos do extrato" onFechar={() => { if (!ocupado) setConferencia(null); }}>
        <p className="text-sm text-muted-foreground">Data e valor coincidem. Para cada crédito, indique se ele confirma um pagamento manual ou representa outro recebimento.</p>
        <div className="my-3 max-h-[45vh] space-y-3 overflow-y-auto">
          {conferencia.linhas.map((linha) => <label key={linha.chave} className="block rounded-lg border p-3">
            <span className={ROTULO}>{dataBr(linha.data)} · {brl(linha.valor)} · {linha.descricao}</span>
            <select className={CAMPO} value={escolhas[linha.chave] ?? ''} disabled={ocupado} onChange={(e) => setEscolhas({ ...escolhas, [linha.chave]: e.target.value })}>
              <option value="">Selecione</option>
              <option value="distinto">Crédito distinto, conferido</option>
              {linha.candidatos.map((p) => <option key={p.id} value={p.id}>Mesmo pagamento · {p.hospital} · NF {p.nota}{p.observacao && ` · ${p.observacao}`}</option>)}
            </select>
          </label>)}
        </div>
        <div className="flex justify-end gap-2">
          <Botao tipo="secundario" desabilitado={ocupado} onClick={() => setConferencia(null)}>Cancelar</Botao>
          <Botao ocupado={ocupado} desabilitado={conferencia.linhas.some((l) => !escolhas[l.chave])}
            onClick={() => void importar(conferencia.arquivo, conferencia.linhas)}>Confirmar e importar</Botao>
        </div>
      </Janela>}
      {extratos?.historico.length ? (
        <details className="mt-3 text-sm">
          <summary>Histórico de importações</summary>
          <ul className="mt-2 space-y-1">
            {extratos.historico.map((item, i) => <li key={item.id}>{item.origem.toUpperCase()} · {dataBr(item.ultimo_dia)} · {item.novos} de {item.total} novos{i === 0 ? (item.versao === item.versao_cobertura ? ' · período declarado pelo médico' : ' · falta conferir o período') : ''}</li>)}
          </ul>
          <form className="mt-4 grid gap-2" onSubmit={async (e) => {
            e.preventDefault();
            const r = await chamar('PATCH', '/banco', periodo);
            if (!r.ok) return void toast.error(r.mensagem);
            toast.success('Cobertura registrada.');
            setPeriodo({ inicio: '', fim: '', importacao: '', conferida: false });
            await carregar();
          }}>
            <label>Extrato conferido
              <select className={CAMPO} required value={periodo.importacao} onChange={(e) => setPeriodo({ ...periodo, importacao: e.target.value })}>
                <option value="">Selecione uma importação</option>
                {extratos.historico.slice(0, 1).map((item) => <option key={item.id} value={item.id}>{item.origem.toUpperCase()} · {dataBr(item.ultimo_dia)}</option>)}
              </select>
            </label>
            <label>Início da cobertura<input className={CAMPO} required type="date" value={periodo.inicio} onChange={(e) => setPeriodo({ ...periodo, inicio: e.target.value })} /></label>
            <label>Fim da cobertura<input className={CAMPO} required type="date" value={periodo.fim} onChange={(e) => setPeriodo({ ...periodo, fim: e.target.value })} /></label>
            <label><input type="checkbox" checked={periodo.conferida} onChange={(e) => setPeriodo({ ...periodo, conferida: e.target.checked })} /> Conferi que este período cobre integralmente os canais usados pelos hospitais para pagar as notas.</label>
            <div><button type="submit" disabled={!periodo.conferida} className="rounded-xl border px-3 py-2 disabled:opacity-50">Registrar cobertura</button></div>
          </form>
        </details>
      ) : null}
    </section>
  );
}

type Alocacao = { id: string; demonstrativo_id: string; valor: number; criado_em: string; estornado_em: string | null };

function Movimento({ movimento, estado, hoje, enviar, recarregar }: { movimento: MovimentoBanco } & Pick<PropsDaAba, 'estado' | 'hoje' | 'enviar' | 'recarregar'>) {
  const [historico, setHistorico] = useState<Alocacao[] | null>(null);
  const [partes, setPartes] = useState<Record<string, string>>({});
  const [ocupado, setOcupado] = useState(false);
  const [corrigir, setCorrigir] = useState(false);
  const [estornar, setEstornar] = useState<string | null>(null);
  const [motivo, setMotivo] = useState('');
  const manual = movimento.origem === 'manual_pagamento';
  const dia = diaDe(movimento.data);
  const notas = estado.demonstrativos.filter((d) => !d.exemplo && d.nota_emitida_em && d.nota_emitida_em <= dia &&
    ['nota_emitida', 'nota_enviada'].includes(etapaDe(d)) && saldoDaNota(d) > 0 && !(d.pago_em && d.valor_pago === null));
  const credito = movimento.sentido === 'entrada' && !movimento.demonstrativo_id;
  const [sugestao] = credito && !manual ? sugerirPagamentos([{ data: dia, valor: movimento.valor, descricao: `${movimento.descricao} ${movimento.contraparte}` }], estado.demonstrativos, estado.hospitais) : [];
  const notaManual = historico?.find((item) => !item.estornado_em)?.demonstrativo_id;

  async function carregar() {
    const r = await chamar<Alocacao[]>('GET', `/banco?movimento=${movimento.id}`);
    if (r.ok) setHistorico(r.dados);
    else toast.error(r.mensagem);
  }

  const usado = (historico ?? []).filter((a) => !a.estornado_em).reduce((total, a) => total + Number(a.valor), 0);
  const livre = Math.round((movimento.valor - usado) * 100) / 100;
  const preenchidas = Object.entries(partes).filter(([, valor]) => valor.trim()).map(([demonstrativo_id, valor]) => ({
    demonstrativo_id, valor: lerNumero(valor),
  }));

  async function gravar(corpo: object) {
    setOcupado(true);
    try {
      if (await enviar('POST', '/banco', { movimento_id: movimento.id, ...corpo }, 'Conciliação atualizada.')) {
        setPartes({});
        await carregar();
        setEstornar(null);
      }
    } finally {
      setOcupado(false);
    }
  }

  return (
    <article className="py-3 text-sm">
      <p>{dataBr(dia)} · {movimento.descricao || movimento.contraparte || 'Sem descrição'} · {movimento.sentido === 'saida' ? '−' : '+'}{brl(movimento.valor)}</p>
      {manual && <p className="mt-1"><Selo cor={movimento.manual_confirmado_por ? 'verde' : movimento.manual_estornado_em ? 'neutro' : 'azul'}>{movimento.manual_confirmado_por ? 'Pagamento confirmado pelo extrato' : movimento.manual_estornado_em ? 'Pagamento estornado' : 'Pagamento registrado manualmente'}</Selo>
        {movimento.manual_motivo_estorno && <span> · {movimento.manual_motivo_estorno}</span>}
        {movimento.manual_substitui && <span> · Registro corrigido</span>}</p>}
      {movimento.demonstrativo_id && <p>Vínculo anterior · {quemPaga(estado, movimento.demonstrativo_id)}</p>}
      {sugestao && <p>Provável · {quemPaga(estado, sugestao.demonstrativo_id)}{sugestao.diferenca > 0 && ` · ${brl(sugestao.diferenca)} a menos que a nota`}</p>}
      {credito && (
        <details className="mt-1" onToggle={(e) => { if (e.currentTarget.open) void carregar(); }}>
          <summary>{manual ? 'Consultar histórico do pagamento' : 'Conciliar ou consultar histórico'}</summary>
          {historico && <>
            {!manual && <p className="my-2">Disponível para alocar: {brl(livre)}</p>}
            {historico.map((a) => (
              <div className="my-2 flex flex-wrap items-center gap-2" key={a.id}>
                <span>{quemPaga(estado, a.demonstrativo_id)} · {brl(Number(a.valor))} · {dataBr(diaDe(a.criado_em))}</span>
                {a.estornado_em ? <span>Estornado em {dataBr(diaDe(a.estornado_em))}</span> :
                  <Botao tipo="secundario" ocupado={ocupado} onClick={() => { setMotivo(''); setEstornar(a.id); }}>{manual ? 'Estornar pagamento' : 'Estornar alocação'}</Botao>}
                {manual && !a.estornado_em && <Botao tipo="secundario" onClick={() => setCorrigir(true)}>Corrigir pagamento</Botao>}
              </div>
            ))}
            {!manual && livre > 0 && notas.length > 0 && (
              <div className="mt-3 grid gap-2">
                {notas.map((d) => (
                  <label key={d.id} className="flex flex-wrap items-center gap-2">
                    {quemPaga(estado, d.id)} · saldo {brl(saldoDaNota(d))}
                    <input className={`${CAMPO} max-w-36`} inputMode="decimal" placeholder="Valor a alocar" value={partes[d.id] ?? ''}
                      onChange={(e) => setPartes({ ...partes, [d.id]: e.target.value })} />
                  </label>
                ))}
                <div><Botao ocupado={ocupado} desabilitado={!preenchidas.length || preenchidas.some(({ valor }) => valor === null || valor <= 0)}
                  onClick={() => void gravar({ partes: preenchidas })}>Confirmar alocações</Botao></div>
              </div>
            )}
          </>}
        </details>
      )}
      {corrigir && notaManual && !movimento.manual_estornado_em && <FormularioPagamento estado={estado} hoje={hoje} recarregar={recarregar}
        correcao={{ movimento, notaId: notaManual }} fechar={() => { setCorrigir(false); void carregar(); }} />}
      {estornar && <Janela titulo={manual ? 'Estornar pagamento' : 'Estornar alocação'} onFechar={() => { if (!ocupado) setEstornar(null); }}>
        <p className="text-sm text-muted-foreground">O saldo da nota será recalculado. O registro original ficará no histórico.</p>
        {manual && <label className="mt-3 block"><span className={ROTULO}>Motivo do estorno</span><textarea className={CAMPO} maxLength={500} value={motivo} onChange={(e) => setMotivo(e.target.value)} /></label>}
        <div className="mt-4 flex justify-end gap-2"><Botao tipo="secundario" desabilitado={ocupado} onClick={() => setEstornar(null)}>Voltar</Botao>
          <Botao ocupado={ocupado} desabilitado={manual && motivo.trim().length < 3} onClick={async () => {
            if (!manual) return gravar({ estorno_id: estornar });
            setOcupado(true);
            try {
              if (await enviar('POST', '/banco', { acao: 'estornar_pagamento', anterior: movimento.id, motivo }, 'Pagamento estornado.')) {
                setEstornar(null);
                await carregar();
              }
            } finally { setOcupado(false); }
          }}>Confirmar estorno</Botao>
        </div>
      </Janela>}
    </article>
  );
}
