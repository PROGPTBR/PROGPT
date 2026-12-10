'use client';

import { useMemo, useRef, useState } from 'react';
import { CheckCircle2, Download, FileSpreadsheet, FileUp, Loader2, RefreshCw, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';

import type { PreviaImportacao, TipoImportacao } from '@/lib/medico/importacoes';
import type { Entrada } from '@/lib/medico/types';
import { Botao, brl, CAMPO, dataBr, Janela, ROTULO, Selo, TD, TH, type PropsDaAba } from './ui';

const COR = {
  novo: 'verde',
  complementar: 'azul',
  duplicado: 'azul',
  incompleto: 'amarelo',
  divergente: 'vermelho',
  necessita_conferencia: 'amarelo',
} as const;

const ROTULOS = {
  novo: 'Novo',
  complementar: 'Complementar cirurgia',
  duplicado: 'Já cadastrado',
  incompleto: 'Informação incompleta',
  divergente: 'Dados divergentes',
  necessita_conferencia: 'Necessita de conferência',
} as const;

export function ImportadorDocumentos({ tipo, estado, hoje, recarregar, abrirInicial = false }: Pick<PropsDaAba, 'estado' | 'hoje' | 'recarregar'> & { tipo: TipoImportacao; abrirInicial?: boolean }) {
  const [aberto, setAberto] = useState(abrirInicial);
  const [hospitalId, setHospitalId] = useState(estado.hospitais[0]?.id ?? '');
  const [competencia, setCompetencia] = useState(hoje.slice(0, 7));
  const [observacoes, setObservacoes] = useState('');
  const [arquivos, setArquivos] = useState<File[]>([]);
  const [previas, setPrevias] = useState<PreviaImportacao[]>([]);
  const [ocupado, setOcupado] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const historico = useMemo(() => (estado.importacoes ?? []).filter((item) => item.contexto?.tipo === tipo), [estado.importacoes, tipo]);
  const titulo = tipo === 'cirurgias' ? 'Importar arquivo de cirurgias' : 'Importar demonstrativo hospitalar';

  async function preparar() {
    if (!hospitalId || !competencia || !arquivos.length) return toast.error('Informe o hospital, a competência e pelo menos um arquivo.');
    if (arquivos.length > 10) return toast.error('Envie no máximo 10 arquivos por lote.');
    setOcupado(true);
    const resultados: PreviaImportacao[] = [];
    for (const arquivo of arquivos) {
      const form = new FormData();
      form.set('tipo', tipo);
      form.set('hospital_id', hospitalId);
      form.set('competencia', competencia);
      form.set('observacoes', observacoes);
      form.set('arquivo', arquivo);
      try {
        const resposta = await fetch('/api/medico/importacoes', { method: 'POST', body: form });
        const dados = (await resposta.json().catch(() => ({}))) as { previa?: PreviaImportacao; message?: string };
        if (!resposta.ok || !dados.previa) toast.error(`${arquivo.name}: ${dados.message ?? 'não foi possível ler o arquivo.'}`);
        else resultados.push(dados.previa);
      } catch {
        toast.error(`${arquivo.name}: sem conexão.`);
      }
    }
    setPrevias(resultados);
    setOcupado(false);
    await recarregar();
  }

  async function confirmar() {
    const bloqueada = previas.find((previa) => previa.motivo || previa.linhas.some((linha) => ['incompleto', 'divergente', 'necessita_conferencia'].includes(linha.situacao)));
    if (bloqueada) return toast.error('Confira as inconsistências indicadas antes de confirmar o lote.');
    setOcupado(true);
    let concluidas = 0;
    for (const previa of previas) {
      const resposta = await fetch(`/api/medico/importacoes/${previa.id}`, { method: 'POST' });
      const dados = (await resposta.json().catch(() => ({}))) as { message?: string };
      if (!resposta.ok) toast.error(`${previa.documento.nome}: ${dados.message ?? 'falha na confirmação.'}`);
      else concluidas += 1;
    }
    setOcupado(false);
    await recarregar();
    if (concluidas === previas.length) {
      toast.success(`${concluidas} ${concluidas === 1 ? 'arquivo importado' : 'arquivos importados'} com segurança.`);
      setPrevias([]);
      setArquivos([]);
      setAberto(false);
    }
  }

  function escolher(lista: FileList | null) {
    if (!lista) return;
    setArquivos(Array.from(lista).slice(0, 10));
    setPrevias([]);
  }

  return (
    <>
      <Botao tipo="secundario" onClick={() => setAberto(true)}>
        <FileUp className="h-4 w-4" aria-hidden /> Importar arquivo
      </Botao>
      {aberto && (
        <Janela titulo={titulo} onFechar={() => setAberto(false)} larga>
          <div className="space-y-4 text-sm">
            <p className="text-muted-foreground">Envie XLSX (até 5 MB para leitura) ou PDF com texto extraível (até 20 MB). Máximo de 10 arquivos por lote e 300 procedimentos por arquivo.</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <label><span className={ROTULO}>Hospital</span><select className={CAMPO} value={hospitalId} onChange={(e) => setHospitalId(e.target.value)}>
                <option value="">Escolha</option>{estado.hospitais.filter((h) => !h.exemplo).map((h) => <option key={h.id} value={h.id}>{h.nome}</option>)}
              </select></label>
              <label><span className={ROTULO}>Competência de referência</span><input className={CAMPO} type="month" value={competencia} onChange={(e) => setCompetencia(e.target.value)} /></label>
            </div>
            <label><span className={ROTULO}>Observações (opcional)</span><input className={CAMPO} maxLength={500} value={observacoes} onChange={(e) => setObservacoes(e.target.value)} /></label>
            <button type="button" onClick={() => input.current?.click()} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); escolher(e.dataTransfer.files); }}
              className="flex min-h-32 w-full flex-col items-center justify-center rounded-2xl border-2 border-dashed border-medico/30 bg-medico/5 px-4 text-center hover:border-medico/60">
              <FileSpreadsheet className="mb-2 h-7 w-7 text-medico" aria-hidden />
              <strong>Arraste os arquivos ou clique para escolher</strong>
              <span className="mt-1 text-xs text-muted-foreground">{arquivos.length ? arquivos.map((f) => f.name).join(', ') : 'XLSX ou PDF'}</span>
            </button>
            <input ref={input} className="hidden" type="file" multiple accept=".xlsx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => escolher(e.target.files)} />
            {!previas.length ? (
              <div className="flex justify-end"><Botao ocupado={ocupado} desabilitado={!arquivos.length} onClick={() => void preparar()}>Ler e conferir</Botao></div>
            ) : (
              <div className="space-y-4">
                {previas.map((previa) => <Previa key={previa.id} previa={previa} />)}
                <div className="flex flex-wrap justify-end gap-2">
                  <Botao tipo="secundario" onClick={() => { setPrevias([]); setArquivos([]); }}>Escolher outros</Botao>
                  <Botao ocupado={ocupado} onClick={() => void confirmar()}>Confirmar importação em lote</Botao>
                </div>
              </div>
            )}
            {historico.length > 0 && <Historico itens={historico} />}
          </div>
        </Janela>
      )}
    </>
  );
}

export function Previa({ previa, compacta = false }: { previa: PreviaImportacao; compacta?: boolean }) {
  return <section className="w-full min-w-0 rounded-2xl border border-border p-3">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0 [overflow-wrap:anywhere]"><strong>{previa.documento.nome}</strong><p className="text-xs text-muted-foreground">{previa.hospital} · {previa.competencia} · {previa.quantidade} procedimentos · {previa.valor_total === null ? 'total não informado por completo' : brl(previa.valor_total)}</p></div>
      {previa.motivo && <Selo cor="amarelo">Necessita de conferência</Selo>}
    </div>
    {previa.motivo && <p className="mb-3 rounded-xl bg-amber-500/10 px-3 py-2 text-amber-900"><TriangleAlert className="mr-1 inline h-4 w-4" />{previa.motivo}</p>}
    <div role="region" aria-label="Tabela da prévia do documento" tabIndex={0}
      className={`w-full max-w-full overflow-auto rounded-xl border border-border focus-visible:outline focus-visible:outline-2 focus-visible:outline-medico ${compacta ? 'max-h-52 sm:max-h-64' : 'max-h-72'}`}>
      <table className={`w-full text-xs ${compacta ? 'min-w-[31rem] [&_td]:px-2 [&_th]:px-2' : ''}`}><thead className="sticky top-0 z-10 bg-muted text-left"><tr>
      <th className={TH}>ID</th><th className={TH}>Data</th><th className={TH}>Paciente</th><th className={TH}>Procedimento</th><th className={`${TH} text-right`}>Previsto</th><th className={`${TH} text-right`}>Autorizado</th><th className={TH}>Validação</th>
    </tr></thead><tbody className="divide-y divide-border">{previa.linhas.map((linha, i) => <tr key={`${linha.registro}-${i}`}>
      <td className={TD}>{linha.registro || '—'}</td><td className={TD}>{dataBr(linha.data)}</td><td className={TD}>{linha.paciente || '—'}</td><td className={TD}>{linha.procedimento || '—'}</td><td className={`${TD} text-right`}>{brl(linha.previsto)}</td><td className={`${TD} text-right`}>{brl(linha.autorizado)}</td><td className={TD}><Selo cor={COR[linha.situacao]}>{ROTULOS[linha.situacao]}</Selo><p className="mt-1 max-w-xs text-[11px] text-muted-foreground">{linha.motivo}</p></td>
    </tr>)}</tbody></table></div>
  </section>;
}

function Historico({ itens }: { itens: Entrada[] }) {
  return <details className="rounded-2xl bg-muted/40 p-3"><summary className="cursor-pointer font-medium">Arquivos importados ({itens.length})</summary>
    <ul className="mt-3 space-y-2">{itens.map((item) => {
      const documento = item.anexos_guardados?.[0];
      const status = item.tratado_em ? 'Processado' : item.processar_em ? 'Em processamento' : item.leitura?.motivo ? 'Necessita de conferência' : 'Aguardando confirmação';
      return <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-background px-3 py-2">
        <span><strong>{documento?.nome ?? item.assunto}</strong><small className="block text-muted-foreground">{new Date(item.recebido_em).toLocaleString('pt-BR')} · {item.contexto?.competencia} · {item.leitura?.linhas.length ?? 0} procedimentos</small></span>
        <span className="flex items-center gap-2">{status === 'Processado' ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : status === 'Em processamento' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4 text-amber-600" />}<Selo cor={status === 'Processado' ? 'verde' : 'amarelo'}>{status}</Selo>{documento && <a className="rounded-full bg-muted p-2" href={`/api/medico/documentos/${documento.id}`} title="Baixar original"><Download className="h-4 w-4" /></a>}</span>
      </li>;
    })}</ul>
  </details>;
}
