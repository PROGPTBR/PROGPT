'use client';

import { useMemo, useState } from 'react';
import { ChevronDown, FileUp, Mail, Paperclip, Plus, Trash2, Undo2, Zap } from 'lucide-react';
import { toast } from 'sonner';

import { CompradorImportDialog } from '@/components/assistants/CompradorImportDialog';
import { statusMedico } from '@/lib/medico/status-medico';
import { competenciaBr, competenciaCanonica } from '@/lib/medico/competencia';
import { StatusDoMedico } from './StatusDoMedico';
import { cirurgiaRealizada } from '@/lib/medico/agenda';
import { casarItens, ETAPA_LABEL, ETAPA_LABEL_DIRETO, ETAPAS, etapaDe, PROXIMO_PASSO, PROXIMO_PASSO_DIRETO, saldoDaNota, situacaoFinanceira, totalDosItens, valorRecebido, type Etapa } from '@/lib/medico/conciliacao';
import { cobrancaAoPaciente, envioDaNota, pedidoDeNota, pedidoDeNotaDireto } from '@/lib/medico/mensagens';
import { ItemDemonstrativoSchema, type Demonstrativo, type Entrada } from '@/lib/medico/types';
import { TIPOS_ENTRADA } from '@/lib/medico/documento-leitura';
import { hospitalDaRevisaoDeRemetente, REMETENTE_SEM_AUTENTICACAO, REMETENTE_SEM_AUTORIZACAO } from '@/lib/medico/revisao-remetente';
import { hospitalPeloNome } from './Cirurgias';
import { Anexar, ListaDeDocumentos } from './Documentos';
import { Botao, brl, CAMPO, CARTAO, chamar, dataBr, Janela, JanelaDeMensagem, lerNumero, ROTULO, Selo, TD, TH, type PropsDaAba, Info } from './ui';
import { ImportadorDocumentos } from './ImportadorDocumentos';

// Demonstrativos e notas: cada demonstrativo que o hospital manda percorre
// recebido → nota pedida ao contador → nota emitida → nota enviada → pago.

const SITUACAO_LINHA: Record<string, string> = {
  conciliada: 'Conciliada',
  divergencia_de_valores: 'Divergência de valores',
  informacoes_insuficientes: 'Informações insuficientes',
  correspondencia_ambigua: 'Correspondência ambígua',
  ja_conciliada: 'Cirurgia já conciliada',
  aguarda_realizacao: 'Aguardando confirmação na Agenda',
};

const COR_ETAPA: Record<Etapa, 'amarelo' | 'azul' | 'verde'> = {
  recebido: 'amarelo',
  nota_pedida: 'azul',
  nota_emitida: 'amarelo',
  nota_enviada: 'azul',
  pago: 'verde',
};

const DATA_DA_ETAPA: Record<Etapa, keyof Demonstrativo> = {
  recebido: 'recebido_em',
  nota_pedida: 'nota_pedida_em',
  nota_emitida: 'nota_emitida_em',
  nota_enviada: 'nota_enviada_em',
  pago: 'pago_em',
};

export function Demonstrativos(props: PropsDaAba & { abrir?: string | null }) {
  const { estado, enviar, hoje, recarregar } = props;
  const [novo, setNovo] = useState(props.abrir === 'demonstrativo');
  const [direto, setDireto] = useState(props.abrir === 'direto');
  const [conferindo, setConferindo] = useState<Entrada | null>(null);
  const emails = [...estado.entradas.filter((e) => e.canal === 'email'), ...(estado.revisoes_remetentes ?? [])];

  if (estado.hospitais.length === 0) {
    return <p className={`${CARTAO} text-sm text-muted-foreground`}>Cadastre pelo menos um hospital em &quot;Cadastros&quot; para registrar demonstrativos.</p>;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-1 text-xl font-semibold">
          Demonstrativos e notas <Info>Registre o demonstrativo assim que o hospital mandar: o sistema confere com as suas cirurgias e acompanha a nota até o pagamento. Cobrança direta é para quando o paciente paga na hora.</Info>
        </h2>
        <div className="flex flex-wrap gap-2">
          <ImportadorDocumentos tipo="demonstrativo" estado={estado} hoje={hoje} recarregar={recarregar} abrirInicial={props.abrir === 'importar-demonstrativo'} />
          <Botao tipo="secundario" onClick={() => setDireto(true)}>
            <Zap className="h-4 w-4" aria-hidden /> Pagou na hora
          </Botao>
          <Botao onClick={() => setNovo(true)}>
            <Plus className="h-4 w-4" aria-hidden /> Demonstrativo
          </Botao>
        </div>
      </div>

      {emails.map((e) => {
        const processando = !!e.processar_em && Date.parse(e.processar_em) > Date.now();
        const revisaoRemetente = e.leitura?.motivo === REMETENTE_SEM_AUTORIZACAO || e.leitura?.motivo === REMETENTE_SEM_AUTENTICACAO;
        const demonstrativo = estado.demonstrativos.find((d) => d.id === e.leitura?.demonstrativo_aplicado || d.entrada_origem_id === e.id);
        return (
        <div key={e.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-medico/40 bg-medico/5 px-4 py-3 text-sm">
          <div className="min-w-0 space-y-1">
            <p><Mail className="mr-1.5 inline h-4 w-4 text-medico" aria-hidden />
              <strong>Chegou por e-mail:</strong> {e.assunto || 'sem assunto'}
              <span className="text-muted-foreground"> · {e.remetente}</span>
            </p>
            {processando ? <p>Aguardando processamento.</p> : e.leitura && (
              <p><strong>{TIPOS_ENTRADA[e.leitura.tipo]}.</strong> {e.leitura.motivo}
                {e.leitura.valorDocumento !== undefined && <> Valor indicado no documento: {brl(e.leitura.valorDocumento)}.</>}
                {e.leitura.demonstrativoSugerido && <> <a className="underline" href={`#demonstrativo-${e.leitura.demonstrativoSugerido}`}>Ver demonstrativo sugerido</a>.</>}
              </p>
            )}
            {!processando && e.leitura?.tipo === 'nota' && (
              <p>Abra o original e consulte a chave ou o código no portal oficial indicado na nota. Use o portal da prefeitura para notas municipais.</p>
            )}
            {e.anexos_guardados?.map((a) => (
              <a key={a.id} className="mr-3 inline-flex max-w-full items-start gap-1 break-all underline" href={`/api/medico/documentos/${a.id}`} target="_blank" rel="noopener noreferrer" title={TIPOS_ENTRADA[a.tipo]}><Paperclip className="h-4 w-4 shrink-0" aria-hidden />{a.nome}</a>
            ))}
            {!processando && revisaoRemetente && <RevisaoDeRemetente entrada={e} estado={estado} enviar={enviar} />}
            {!!e.revisao_remetente?.length && <details>
              <summary className="cursor-pointer">Histórico da revisão do remetente</summary>
              <ul>{e.revisao_remetente.map((evento) => (
                <li key={`${evento.acao}-${evento.em}`}>
                  {new Date(evento.em).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })} · {evento.acao === 'autorizar' ? 'Remetente autorizado' : 'Reprocessamento solicitado'}
                </li>
              ))}</ul>
            </details>}
            {!processando && e.leitura?.demonstrativoSugerido && (
              <VincularNotaRecebida entrada={e} hoje={hoje} enviar={enviar} estado={estado} />
            )}
            {!!e.leitura?.linhas.length && (
              <details>
                <summary className="cursor-pointer">Dados identificados ({e.leitura.linhas.length})</summary>
                <ul className="space-y-1">
                  {e.leitura.linhas.map((linha, i) => (
                    <li key={i} className="text-muted-foreground">
                      {[SITUACAO_LINHA[e.leitura?.processamento_linhas?.[i]?.situacao ?? ''], linha.registro, linha.hospital, linha.competencia, linha.data && dataBr(linha.data), linha.paciente, linha.procedimento,
                        linha.previsto !== null && `Previsto: ${brl(linha.previsto)}`,
                        linha.autorizado !== null && `Autorizado: ${brl(linha.autorizado)}`,
                        linha.pago !== null && `Pago no documento: ${brl(linha.pago)}`].filter(Boolean).join(' · ')}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {!e.tratado_em && !demonstrativo && <Botao tipo="secundario" onClick={() => void enviar('POST', '/entradas', { ids: [e.id] }, 'E-mail descartado.')}>
              Descartar
            </Botao>}
            {!processando && !revisaoRemetente && !e.tratado_em && <Botao tipo="secundario" onClick={() => void enviar('PATCH', '/entradas', { id: e.id }, 'Conferência do e-mail concluída.')}>{e.leitura ? 'Reprocessar' : 'Ler e-mail e anexos'}</Botao>}
            {demonstrativo && <a className="underline" href={`#demonstrativo-${demonstrativo.id}`}>Ver resultado da conciliação</a>}
            {!processando && !revisaoRemetente && !e.tratado_em && !demonstrativo && (!e.leitura || ['autorizacao', 'complementar'].includes(e.leitura.tipo)) &&
              <Botao onClick={() => setConferindo(e)}>Conferir demonstrativo</Botao>}
          </div>
        </div>
        );
      })}

      {estado.demonstrativos.length === 0 ? (
        emails.length === 0 && <p className={`${CARTAO} text-sm text-muted-foreground`}>Nenhum demonstrativo registrado ainda.</p>
      ) : (
        <div className="space-y-4 xl:grid xl:grid-cols-2 xl:items-start xl:gap-5 xl:space-y-0">
          {estado.demonstrativos.map((d) => (
            <CartaoDoDemonstrativo key={d.id} d={d} {...props} />
          ))}
        </div>
      )}

      {novo && <NovoDemonstrativo {...props} onFechar={() => setNovo(false)} />}
      {conferindo && <NovoDemonstrativo {...props} entrada={conferindo} onFechar={() => setConferindo(null)} />}
      {direto && <NovaCobrancaDireta {...props} onFechar={() => setDireto(false)} />}
    </div>
  );
}

function RevisaoDeRemetente({ entrada, estado, enviar }: { entrada: Entrada } & Pick<PropsDaAba, 'estado' | 'enviar'>) {
  const [aberta, setAberta] = useState(false);
  const [confirmado, setConfirmado] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const hospital = hospitalDaRevisaoDeRemetente(entrada, estado.hospitais);
  const remetente = entrada.autenticacao_consultada && entrada.leitura?.motivo === REMETENTE_SEM_AUTORIZACAO
    ? entrada.remetente_verificado?.trim().toLowerCase() : null;
  const temOriginal = entrada.anexos_guardados?.some((a) => ['autorizacao', 'complementar'].includes(a.tipo));
  const autorizado = !!remetente && !!hospital?.emails_demonstrativos?.includes(remetente);

  async function executar(acao: 'autorizar' | 'reprocessar') {
    if (!hospital || !remetente || !temOriginal) return;
    setOcupado(true);
    try {
      const resultado = await enviar('PATCH', '/entradas', {
        id: entrada.id, hospital_id: hospital.id, remetente, acao, confirmado: true,
      }, acao === 'autorizar' ? 'Remetente autorizado para este hospital.' : 'Reprocessamento concluído. Confira o resultado abaixo.');
      if (resultado) setAberta(false);
    } finally {
      setOcupado(false);
    }
  }

  return <div className="space-y-2 rounded-xl border border-border bg-background p-3">
    <p className="font-semibold">{autorizado ? 'Remetente autorizado no hospital' : 'Confira o remetente antes de continuar'}</p>
    <p className="break-all"><strong>E-mail autenticado</strong> · {remetente ?? 'Sem confirmação'}</p>
    <p><strong>Hospital identificado</strong> · {hospital?.nome ?? 'Sem correspondência única no cadastro'}</p>
    {!hospital || !remetente || !temOriginal ? (
      <p className="text-muted-foreground">Confira o original e o cadastro do hospital. A autorização exige um hospital identificado, o anexo original e um e-mail autenticado.</p>
    ) : autorizado ? (
      <Botao tipo="secundario" ocupado={ocupado} onClick={() => void executar('reprocessar')}>Reprocessar demonstrativo</Botao>
    ) : (
      <Botao tipo="secundario" onClick={() => { setConfirmado(false); setAberta(true); }}>Conferir e autorizar remetente</Botao>
    )}
    {aberta && <Janela titulo="Autorizar remetente de demonstrativos" onFechar={() => { if (!ocupado) setAberta(false); }}>
      <div className="space-y-4 text-sm">
        <p className="break-words">Ao autorizar <strong>{remetente}</strong>, outros demonstrativos enviados por esse endereço também poderão ser processados para <strong>{hospital?.nome}</strong>.</p>
        <label className="flex items-start gap-2">
          <input className="mt-1" type="checkbox" checked={confirmado} onChange={(e) => setConfirmado(e.target.checked)} />
          <span>Conferi o documento original e confirmei que este endereço pode enviar demonstrativos para este hospital.</span>
        </label>
        <Botao desabilitado={!confirmado} ocupado={ocupado} onClick={() => void executar('autorizar')}>Autorizar somente para este hospital</Botao>
      </div>
    </Janela>}
  </div>;
}

function VincularNotaRecebida({ entrada, hoje, enviar, estado }: { entrada: Entrada; hoje: string; enviar: PropsDaAba['enviar']; estado: PropsDaAba['estado'] }) {
  const anexos = entrada.anexos_guardados?.filter((a) => a.tipo === 'nota') ?? [];
  const [documento, setDocumento] = useState(anexos.length === 1 ? anexos[0]!.id : '');
  const [numero, setNumero] = useState('');
  const [data, setData] = useState(hoje);
  const [total, setTotal] = useState('');
  const [liquido, setLiquido] = useState('');
  const [conferiu, setConferiu] = useState(false);
  const [autorizar, setAutorizar] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  if (!anexos.length) return null;
  const nota = estado.demonstrativos.find((d) => d.id === entrada.leitura?.demonstrativoSugerido);
  const hospital = estado.hospitais.find((h) => h.id === nota?.hospital_id);
  const destinatario = hospital?.email_notas || hospital?.email_financeiro || hospital?.email || '';
  const controle = estado.automacao.financeiro?.find((f) => f.id === 'envio_autorizado');
  const podeAutorizar = !!destinatario && !!controle?.operacional;

  async function vincular() {
    setOcupado(true);
    try {
      await enviar('POST', '/entradas/confirmar-nota', {
        entrada_id: entrada.id, documento_id: documento, numero, data,
        total: lerNumero(total), liquido: lerNumero(liquido),
        ...(autorizar && podeAutorizar ? { autorizar_envio: { conferido: true, destinatario } } : {}),
      }, autorizar && podeAutorizar ? 'Nota vinculada. Envio autorizado e aguardando a próxima rodada.' : 'Nota vinculada com conferência manual.');
    } finally {
      setOcupado(false);
    }
  }

  return (
    <details className="mt-2">
      <summary>Vincular nota após conferência</summary>
      <p className="mt-1 text-xs text-muted-foreground">
        Compare emitente, tomador, número, data, valor e situação da nota com a{' '}
        <a className="underline" href="https://www.gov.br/pt-br/servicos/consultar-nota-fiscal-de-servico-eletronica" target="_blank" rel="noreferrer">consulta oficial de NFS-e</a>
        {' '}ou com o portal da prefeitura. A conferência fica registrada como manual.
      </p>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <label><span className={ROTULO}>Anexo fiscal</span>
          <select className={CAMPO} value={documento} onChange={(e) => setDocumento(e.target.value)}>
            <option value="">Selecione o anexo</option>
            {anexos.map((anexo) => <option key={anexo.id} value={anexo.id}>{anexo.nome}</option>)}
          </select>
        </label>
        <label><span className={ROTULO}>Número fiscal</span><input className={CAMPO} value={numero} onChange={(e) => setNumero(e.target.value)} /></label>
        <label><span className={ROTULO}>Data de emissão</span><input className={CAMPO} type="date" max={hoje} value={data} onChange={(e) => setData(e.target.value)} /></label>
        <label><span className={ROTULO}>Valor bruto</span><input className={CAMPO} inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} /></label>
        <label><span className={ROTULO}>Valor líquido após retenções (opcional)</span><input className={CAMPO} inputMode="decimal" value={liquido} onChange={(e) => setLiquido(e.target.value)} /></label>
        <label className="flex items-center gap-2 sm:col-span-2"><input type="checkbox" checked={conferiu} onChange={(e) => setConferiu(e.target.checked)} /> Conferi o original e os dados fiscais</label>
        {podeAutorizar && <label className="flex items-start gap-2 sm:col-span-2">
          <input type="checkbox" checked={autorizar} onChange={(e) => setAutorizar(e.target.checked)} />
          <span>Autorizo o envio deste original para <strong>{destinatario}</strong> na próxima rodada. A conferência será registrada como manual.</span>
        </label>}
        <div><Botao ocupado={ocupado} desabilitado={!conferiu || !documento || !numero.trim() || !data || !(lerNumero(total) ?? 0) || (!!liquido.trim() && !(lerNumero(liquido) ?? 0))}
          onClick={() => void vincular()}>{autorizar && podeAutorizar ? 'Vincular e autorizar envio' : 'Registrar nota vinculada'}</Botao></div>
      </div>
    </details>
  );
}

function CartaoDoDemonstrativo({ d, estado, hoje, enviar, recarregar }: PropsDaAba & { d: Demonstrativo }) {
  const hospital = estado.hospitais.find((h) => h.id === d.hospital_id);
  const etapa = etapaDe(d);
  const indice = ETAPAS.indexOf(etapa);
  const [aberto, setAberto] = useState(false);
  const [mensagem, setMensagem] = useState<'pedido' | 'envio' | null>(null);
  const [anexos, setAnexos] = useState(false);
  const docs = estado.documentos.filter((x) => x.demonstrativo_id === d.id);
  const direto = d.tipo === 'direto';
  const rotulos = direto ? ETAPA_LABEL_DIRETO : ETAPA_LABEL;
  const canais = estado.integracoes.email_envio ? (['email'] as const) : ([] as const);
  const aoEnviar = async () => {
    await recarregar();
    setMensagem(null);
  };
  const [numero, setNumero] = useState('');
  const [dataNota, setDataNota] = useState(hoje);
  const [liquido, setLiquido] = useState('');
  const [valorPago, setValorPago] = useState(String(saldoDaNota(d).toFixed(2)).replace('.', ','));
  const [dataPago, setDataPago] = useState(hoje);
  const [ocupado, setOcupado] = useState(false);
  const [fontePagamento, setFontePagamento] = useState('');
  const [marcoPagamento, setMarcoPagamento] = useState('envio');
  const [inicioPagamento, setInicioPagamento] = useState('');
  const [vencePagamento, setVencePagamento] = useState('');
  const [fonteDivergencia, setFonteDivergencia] = useState('');
  const [motivoDivergencia, setMotivoDivergencia] = useState('valor');
  if (!hospital) return null;

  async function gravar(patch: Record<string, unknown>, sucesso: string) {
    setOcupado(true);
    try {
      return await enviar('PATCH', `/demonstrativos/${d.id}`, patch, sucesso);
    } finally {
      setOcupado(false);
    }
  }

  function voltar() {
    const patch: Record<string, unknown> =
      etapa === 'pago'
        ? { pago_em: null, valor_pago: null }
        : etapa === 'nota_enviada'
          ? { nota_enviada_em: null }
          : etapa === 'nota_emitida'
            ? { nota_emitida_em: null, nota_numero: '' }
            : { nota_pedida_em: null };
    void gravar(patch, 'Etapa desfeita.');
  }

  const temSituacaoFinanceira = d.nota_enviada_em || d.pago_em || d.recebido_alocado;
  const confirmacaoPagamento = d.conferencia_hospitalar?.pagamento;
  const confirmacaoDivergencia = d.conferencia_hospitalar?.divergencia;


  return (
    <article id={`demonstrativo-${d.id}`} className="rounded-3xl bg-neutral-50 p-4 ring-1 ring-black/[0.05] sm:p-5 lg:rounded-[2rem] lg:bg-white lg:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-base font-semibold">{direto ? d.pagador_nome || 'Paciente' : hospital.nome}</h3>
          <p className="truncate text-sm text-neutral-500">
            {direto ? `${d.itens[0]?.procedimento || 'Procedimento'} · ${dataBr(d.recebido_em)}` : `${d.referencia ? competenciaBr(d.referencia) : dataBr(d.recebido_em)} · ${d.itens.length} ${d.itens.length === 1 ? 'procedimento' : 'procedimentos'}`}
            {d.nota_numero && ` · nota ${d.nota_numero}`}
          </p>
        </div>
        <div className="text-right">
          <div className="text-lg font-semibold">{brl(d.valor_total)}</div>
          {direto ? <Selo cor={COR_ETAPA[etapa]}>{rotulos[etapa]}</Selo> : <StatusDoMedico status={statusMedico(estado, hoje, undefined, d)} />}
        </div>
      </div>

      <ol className="mt-4 flex gap-1" aria-label={`Etapa: ${rotulos[etapa]}`}>
        {ETAPAS.map((e, i) => (
          <li key={e} title={rotulos[e]} className={`h-1.5 flex-1 rounded-full ${i <= indice ? (etapa === 'pago' ? 'bg-emerald-500' : 'bg-medico') : 'bg-neutral-200'}`} />
        ))}
      </ol>
      <p className="mt-1.5 text-xs text-neutral-500">
        {rotulos[etapa]}
        {d[DATA_DA_ETAPA[etapa]] ? ` desde ${dataBr(d[DATA_DA_ETAPA[etapa]] as string)}` : ''}
      </p>

      {!direto && !d.conferencia_documental && competenciaCanonica(d.referencia) && (
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={!!d.cobertura_integral} disabled={ocupado}
            onChange={(e) => void gravar({ cobertura_integral: e.target.checked }, 'Cobertura atualizada.')} />
          O hospital confirmou cobertura integral desta competência
        </label>
      )}
      {!!temSituacaoFinanceira && (
        <p className="mt-3 rounded-xl bg-neutral-100 px-3 py-2 text-sm">
          {situacaoFinanceira(d, estado.hospitais, hoje)} · recebido {brl(valorRecebido(d))} · saldo {brl(saldoDaNota(d))}
        </p>
      )}

      {!direto && d.nota_enviada_em && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          {d.vencimento_em && <span>Vencimento: {dataBr(d.vencimento_em)}</span>}
          {d.contestacao_aberta && <Selo cor="amarelo">Cobrança em revisão</Selo>}
          {etapa !== 'pago' && <Botao tipo="secundario" ocupado={ocupado}
            onClick={() => void gravar({ contestacao_aberta: !d.contestacao_aberta }, d.contestacao_aberta ? 'Revisão encerrada.' : 'Cobrança suspensa para revisão.')}>
            {d.contestacao_aberta ? 'Encerrar revisão' : 'Suspender para revisão'}
          </Botao>}
        </div>
      )}
      {!direto && etapa !== 'pago' && !d.conferencia_documental && !d.contestacao_aberta && (
        <details className="mt-4 rounded-xl border bg-white p-3 text-sm">
          <summary className="cursor-pointer font-medium">Conferência antes de comunicar o hospital</summary>
          {d.nota_enviada_em && (
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              <p className="sm:col-span-2 text-neutral-600">{confirmacaoPagamento
                ? `Vencimento conferido em contrato ou protocolo: ${dataBr(confirmacaoPagamento.vencimento)}.`
                : 'Confirme o vencimento contratual antes de autorizar uma cobrança. A previsão do sistema serve para acompanhamento.'}
                {' '}Confira também os extratos e registre créditos na aba Banco.</p>
              <label><span className={ROTULO}>Evento que inicia o prazo</span>
                <select className={CAMPO} value={marcoPagamento} onChange={(e) => setMarcoPagamento(e.target.value)}>
                  <option value="envio">Envio da nota</option><option value="aceite">Aceite hospitalar</option>
                  <option value="protocolo">Protocolo</option><option value="outro">Outro evento contratual</option>
                </select>
              </label>
              <label><span className={ROTULO}>Data do evento</span>
                <input type="date" className={CAMPO} value={inicioPagamento || (marcoPagamento === 'envio' ? d.nota_enviada_em : '')}
                  onChange={(e) => setInicioPagamento(e.target.value)} /></label>
              <label><span className={ROTULO}>Vencimento contratual</span>
                <input type="date" className={CAMPO} value={vencePagamento} onChange={(e) => setVencePagamento(e.target.value)} /></label>
              <label><span className={ROTULO}>Fonte da confirmação</span>
                <input className={CAMPO} value={fontePagamento} maxLength={240} placeholder="Ex.: protocolo do hospital"
                  onChange={(e) => setFontePagamento(e.target.value)} /></label>
              <div className="flex flex-wrap gap-2 sm:col-span-2">
                <Botao tipo="secundario" ocupado={ocupado} desabilitado={fontePagamento.trim().length < 3 || !vencePagamento || (!inicioPagamento && marcoPagamento !== 'envio')}
                  onClick={() => void gravar({ confirmacao_hospitalar: { tipo: 'pagamento', fonte: fontePagamento,
                    marco: marcoPagamento, data_marco: inicioPagamento || d.nota_enviada_em, vencimento: vencePagamento } },
                  'Vencimento contratual confirmado.')}>Confirmar vencimento</Botao>
                {confirmacaoPagamento && <Botao tipo="secundario" ocupado={ocupado}
                  onClick={() => void gravar({ confirmacao_hospitalar: { tipo: 'pagamento', revogar: true } },
                  'Confirmação de vencimento retirada.')}>Retirar confirmação</Botao>}
              </div>
            </div>
          )}
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <p className="sm:col-span-2 text-neutral-600">Confira o demonstrativo e a evidência da divergência antes de autorizar o questionamento.</p>
            <label><span className={ROTULO}>Divergência comprovada</span>
              <select className={CAMPO} value={motivoDivergencia} onChange={(e) => setMotivoDivergencia(e.target.value)}>
                <option value="valor">Diferença de valor</option><option value="glosa">Glosa</option>
                <option value="parcial">Autorização parcial</option><option value="procedimento">Procedimento não reconhecido</option>
              </select>
            </label>
            <label><span className={ROTULO}>Fonte da divergência</span>
              <input className={CAMPO} maxLength={240} value={fonteDivergencia} placeholder="Ex.: referência do demonstrativo ou protocolo"
                onChange={(e) => setFonteDivergencia(e.target.value)} /></label>
            <div className="flex flex-wrap gap-2 sm:col-span-2">
              <Botao tipo="secundario" ocupado={ocupado} desabilitado={fonteDivergencia.trim().length < 3}
                onClick={() => void gravar({ confirmacao_hospitalar: { tipo: 'divergencia', fonte: fonteDivergencia, motivo: motivoDivergencia } },
                'Divergência conferida.')}>Confirmar divergência</Botao>
              {confirmacaoDivergencia && <Botao tipo="secundario" ocupado={ocupado}
                onClick={() => void gravar({ confirmacao_hospitalar: { tipo: 'divergencia', revogar: true } },
                'Confirmação de divergência retirada.')}>Retirar confirmação</Botao>}
            </div>
          </div>
        </details>
      )}
      {d.conferencia_documental && <p className="mt-3 text-sm text-amber-800">Faturamento suspenso até a conferência do demonstrativo.</p>}
      {etapa !== 'pago' && !d.conferencia_documental && (
        <div className="mt-4">
          {!direto && etapa === 'nota_pedida' && <p className="mb-2 text-xs text-muted-foreground">Registre os dados da nota e guarde o original. A confirmação independente só aparece após uma consulta fiscal bem-sucedida.</p>}
          <p className="sr-only">Agora: {(direto ? PROXIMO_PASSO_DIRETO : PROXIMO_PASSO)[etapa]}</p>
          {etapa === 'recebido' && <Botao onClick={() => setMensagem('pedido')}>Pedir a nota ao contador</Botao>}
          {etapa === 'nota_pedida' && (
            <div className="flex flex-wrap items-end gap-2">
              <label>
                <span className={ROTULO}>Número da nota</span>
                <input value={numero} onChange={(e) => setNumero(e.target.value)} className={`${CAMPO} !w-36`} />
              </label>
              <label>
                <span className={ROTULO}>Emitida em</span>
                <input type="date" value={dataNota} onChange={(e) => setDataNota(e.target.value)} className={`${CAMPO} !w-44`} />
              </label>
              <label>
                <span className={`${ROTULO} flex items-center gap-1`}>
                  Líquido da nota (R$) <Info>Valor da NFS-e após retenções. É usado para calcular o saldo a receber.</Info>
                </span>
                <input value={liquido} onChange={(e) => setLiquido(e.target.value)} inputMode="decimal" className={`${CAMPO} !w-36`} />
              </label>
              <Botao ocupado={ocupado} desabilitado={!numero.trim() || !dataNota} onClick={() => gravar({ nota_numero: numero.trim(), nota_emitida_em: dataNota, nota_liquido: lerNumero(liquido) }, 'Nota registrada.')}>
                Registrar nota
              </Botao>
            </div>
          )}
          {etapa === 'nota_emitida' && <Botao onClick={() => setMensagem('envio')}>{direto ? 'Enviar a nota e o Pix ao paciente' : 'Enviar a nota ao hospital'}</Botao>}
          {etapa === 'nota_enviada' && (valorRecebido(d) > 0 ? (
            <p className="text-sm">Registre os próximos créditos na aba Banco para preservar o histórico.</p>
          ) : (
            <div className="flex flex-wrap items-end gap-2">
              <label>
                <span className={ROTULO}>Valor que caiu na conta (R$)</span>
                <input value={valorPago} onChange={(e) => setValorPago(e.target.value)} inputMode="decimal" className={`${CAMPO} !w-44`} />
              </label>
              <label>
                <span className={ROTULO}>Pago em</span>
                <input type="date" value={dataPago} onChange={(e) => setDataPago(e.target.value)} className={`${CAMPO} !w-44`} />
              </label>
              <Botao
                ocupado={ocupado}
                desabilitado={lerNumero(valorPago) == null || !dataPago}
                onClick={() => gravar({ pago_em: dataPago, valor_pago: lerNumero(valorPago) }, 'Pagamento confirmado.')}
              >
                Confirmar pagamento
              </Botao>
            </div>
          ))}
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <button type="button" onClick={() => setAberto((v) => !v)} aria-expanded={aberto} className="inline-flex items-center gap-1 hover:text-foreground">
          <ChevronDown className={`h-4 w-4 transition ${aberto ? 'rotate-180' : ''}`} aria-hidden /> {aberto ? 'Esconder' : 'Ver'} procedimentos
        </button>
        <button type="button" onClick={() => setAnexos((v) => !v)} aria-expanded={anexos} className="inline-flex items-center gap-1 hover:text-foreground">
          <Paperclip className="h-3.5 w-3.5" aria-hidden /> Anexar nota ou comprovante{docs.length > 0 ? ` (${docs.length})` : ''}
        </button>
        {etapa !== 'recebido' && (
          <button type="button" onClick={voltar} disabled={ocupado} className="inline-flex items-center gap-1 hover:text-foreground">
            <Undo2 className="h-3.5 w-3.5" aria-hidden /> Desfazer última etapa
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            if (window.confirm(direto ? 'Apagar esta cobrança direta?' : 'Apagar este demonstrativo? As cirurgias dele voltam a ficar em aberto.')) void enviar('DELETE', `/demonstrativos/${d.id}`, undefined, direto ? 'Cobrança apagada.' : 'Demonstrativo apagado.');
          }}
          className="ml-auto inline-flex items-center gap-1 hover:text-red-600"
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden /> Apagar
        </button>
      </div>

      {(anexos || docs.length > 0) && (
        <div className="mt-3 space-y-2">
          <ListaDeDocumentos documentos={docs} recarregar={recarregar} />
          {anexos && <Anexar recarregar={recarregar} demonstrativoId={d.id} tipoInicial={etapa === 'nota_enviada' || etapa === 'pago' ? 'comprovante' : 'nota'} compacto />}
        </div>
      )}

      {aberto && (
        <div className="mt-3 overflow-x-auto rounded-xl border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-[11px] uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className={TH}>Data</th>
                <th className={TH}>Paciente</th>
                <th className={TH}>Procedimento</th>
                <th className={TH}>Convênio</th>
                <th className={`${TH} text-right`}>Valor</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {d.itens.map((i, k) => (
                <tr key={k}>
                  <td className={`${TD} whitespace-nowrap`}>{dataBr(i.data)}</td>
                  <td className={`${TD} whitespace-nowrap font-medium`}>{i.paciente}</td>
                  <td className={`${TD} min-w-[12rem]`}>{i.procedimento}</td>
                  <td className={`${TD} whitespace-nowrap`}>{i.convenio}</td>
                  <td className={`${TD} whitespace-nowrap text-right`}>{brl(i.valor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {mensagem === 'pedido' && (
        <JanelaDeMensagem
          titulo="Pedir a nota ao contador"
          mensagem={direto ? pedidoDeNotaDireto(d, hospital, estado.config) : pedidoDeNota(d, hospital, estado.config)}
          onFechar={() => setMensagem(null)}
          envio={{ tipo: 'pedido_nota', id: d.id, canais: [...canais], aoEnviar }}
          acao={{
            rotulo: 'Já pedi a nota',
            executar: async () => {
              if (await gravar({ nota_pedida_em: hoje }, 'Marcado: nota pedida ao contador.')) setMensagem(null);
            },
          }}
        />
      )}
      {mensagem === 'envio' && (
        <JanelaDeMensagem
          titulo={direto ? 'Enviar a nota e o Pix ao paciente' : 'Enviar a nota ao hospital'}
          mensagem={direto ? cobrancaAoPaciente(d, estado.config) : envioDaNota(d, hospital, estado.config)}
          aviso={direto && !estado.config.chave_pix ? 'Cadastre a sua chave Pix em Integrações para ela sair na mensagem.' : docs.some((x) => x.tipo === 'nota') ? 'A nota guardada neste recebimento vai anexada sozinha no envio automático.' : 'Ao enviar pelo seu e-mail, anexe o original. Use “Já enviei a nota” no dia do envio para registrar o acompanhamento.'}
          onFechar={() => setMensagem(null)}
          envio={{
            tipo: direto ? 'cobranca_paciente' : 'envio_nota',
            id: d.id,
            canais: [...canais],
            anexo: true,
            aoEnviar,
          }}
          acao={{
            rotulo: 'Já enviei a nota',
            executar: async () => {
              if (await gravar({ nota_enviada_em: hoje }, 'Envio declarado para acompanhamento.')) setMensagem(null);
            },
          }}
        />
      )}
    </article>
  );
}

type ItemLido = { data: string | null; paciente: string; procedimento: string; convenio: string; valor: number | null; registro?: string };

function NovoDemonstrativo({ estado, hoje, enviar, onFechar, entrada }: PropsDaAba & { onFechar: () => void; entrada?: Entrada }) {
  const [hospitalId, setHospitalId] = useState(() => {
    const nomes = [...new Set(entrada?.leitura?.linhas.map((l) => l.hospital).filter(Boolean))];
    return nomes.length === 1 ? hospitalPeloNome(nomes[0]!, estado) : estado.hospitais.length === 1 ? estado.hospitais[0]!.id : '';
  });
  const [recebido, setRecebido] = useState(hoje);
  const [referencia, setReferencia] = useState(() => {
    const refs = [...new Set(entrada?.leitura?.linhas.map((l) => l.competencia).filter(Boolean))];
    return refs.length === 1 ? refs[0]! : '';
  });
  const [texto, setTexto] = useState(() => (entrada ? `${entrada.assunto}\n\n${entrada.texto}`.trim() : ''));
  const [importar, setImportar] = useState(false);
  const [lendo, setLendo] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [criarFaltantes, setCriarFaltantes] = useState(false);
  const [leituraParcial, setLeituraParcial] = useState(false);
  const [itens, setItens] = useState<ItemLido[] | null>(() => {
    const linhas = entrada?.leitura?.linhas;
    if (!linhas?.length || new Set(linhas.map((l) => l.hospital).filter(Boolean)).size > 1
      || new Set(linhas.map((l) => l.competencia).filter(Boolean)).size > 1) return null;
    return linhas.map((l) => ({ ...l, valor: l.autorizado }));
  });
  const [total, setTotal] = useState<number | null>(null);

  async function ler() {
    setLendo(true);
    const r = await chamar<{ leitura: { hospital: string | null; referencia: string | null; valor_total: number | null; leitura_parcial?: boolean; itens: (Omit<ItemLido, 'procedimento' | 'convenio'> & { procedimento: string | null; convenio: string | null })[] } }>(
      'POST',
      '/extrair',
      { tipo: 'demonstrativo', texto },
    );
    setLendo(false);
    if (!r.ok) return void toast.error(r.mensagem);
    const l = r.dados.leitura;
    setLeituraParcial(!!l.leitura_parcial);
    if (l.itens.length === 0) return void toast.error('Não encontrei nenhum procedimento nesse demonstrativo.');
    setItens(l.itens.map((i) => ({ ...i, procedimento: i.procedimento ?? '', convenio: i.convenio ?? '' })));
    setTotal(l.valor_total);
    if (!referencia && l.referencia) setReferencia(l.referencia);
    if (!hospitalId) setHospitalId(hospitalPeloNome(l.hospital, estado));
  }

  const casados = useMemo(() => (itens && hospitalId ? casarItens(itens, estado.cirurgias, hospitalId, hoje) : []), [itens, hospitalId, estado.cirurgias, hoje]);
  const idsCasados = new Set(casados.map((i) => i.cirurgia_id).filter(Boolean));
  const competencia = competenciaCanonica(referencia);
  const deFora = hospitalId && competencia ? estado.cirurgias.filter((c) => c.hospital_id === hospitalId && cirurgiaRealizada(c, hoje)
    && !c.demonstrativo_id && !idsCasados.has(c.id) && competenciaCanonica(c.competencia) === competencia) : [];
  const itensValidos = !leituraParcial && !!itens?.length && itens.every((item) => ItemDemonstrativoSchema.safeParse(item).success);

  async function salvar() {
    if (!itensValidos || !hospitalId || !recebido) return;
    setSalvando(true);
    const r = await enviar<{ casadas: number; criadas: number; cobradas_pagas: number; cobradas_pendentes: number }>('POST', '/demonstrativos', {
      hospital_id: hospitalId,
      referencia,
      recebido_em: recebido,
      valor_total: total,
      itens,
      entrada_id: entrada?.id,
      criar_faltantes: criarFaltantes,
    });
    setSalvando(false);
    if (!r) return;
    toast.success(`Demonstrativo salvo: ${r.casadas} ${r.casadas === 1 ? 'cirurgia conferida' : 'cirurgias conferidas'}${r.criadas > 0 ? `, ${r.criadas} que você não tinha anotado` : ''}.`);
    // O hospital não responde às cobranças: é o demonstrativo que mostra o que entrou.
    if (r.cobradas_pagas + r.cobradas_pendentes > 0) {
      const total = r.cobradas_pagas + r.cobradas_pendentes;
      toast(`Das ${total} ${total === 1 ? 'pendência cobrada' : 'pendências cobradas'} deste hospital, ${r.cobradas_pagas} ${r.cobradas_pagas === 1 ? 'entrou' : 'entraram'} neste demonstrativo e ${r.cobradas_pendentes} ${r.cobradas_pendentes === 1 ? 'continua' : 'continuam'} sem pagamento.`, { duration: 12_000 });
    }
    onFechar();
  }

  return (
    <Janela titulo={entrada ? 'Conferir demonstrativo recebido por e-mail' : 'Novo demonstrativo'} onFechar={onFechar} larga>
      <div className="space-y-4 text-sm">
        <div className="grid gap-3 sm:grid-cols-3">
          <label>
            <span className={ROTULO}>Hospital</span>
            <select value={hospitalId} onChange={(e) => setHospitalId(e.target.value)} className={CAMPO}>
              <option value="">Escolha</option>
              {estado.hospitais.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.nome}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className={ROTULO}>Recebido em</span>
            <input type="date" value={recebido} onChange={(e) => setRecebido(e.target.value)} className={CAMPO} />
          </label>
          <label>
            <span className={ROTULO}>Referência (opcional)</span>
            <input value={referencia} onChange={(e) => setReferencia(e.target.value)} placeholder="ex.: outubro/2026" className={CAMPO} />
          </label>
        </div>

        {!itens ? (
          <>
            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className={ROTULO}>Demonstrativo (cole o texto do e-mail ou importe o arquivo)</span>
                <button type="button" onClick={() => setImportar(true)} className="inline-flex items-center gap-1 text-xs font-medium text-medico hover:underline">
                  <FileUp className="h-3.5 w-3.5" aria-hidden /> Importar PDF, Excel ou Word
                </button>
              </div>
              <textarea value={texto} onChange={(e) => setTexto(e.target.value)} rows={9} className={`${CAMPO} h-auto py-2`} aria-label="Texto do demonstrativo" />
            </div>
            <div className="flex justify-end">
              <Botao ocupado={lendo} desabilitado={texto.trim().length < 10} onClick={ler}>
                Ler demonstrativo
              </Botao>
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p>
                <strong>{itens.length}</strong> {itens.length === 1 ? 'procedimento lido' : 'procedimentos lidos'}, total de <strong>{brl(total ?? totalDosItens(itens))}</strong>.
              </p>
              <button type="button" onClick={() => setItens(null)} className="text-xs text-muted-foreground hover:text-foreground">
                Ler de novo
              </button>
            </div>
            {!hospitalId && <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-amber-900 dark:text-amber-200">Escolha o hospital para conferir com as suas cirurgias.</p>}
            {leituraParcial && <p role="status" className="text-sm text-amber-800">Alguns procedimentos não puderam ser comprovados. Confira o original antes de registrar.</p>}
            {!itensValidos && !leituraParcial && <p role="status" className="text-sm text-muted-foreground">Confira o original. Cada linha precisa de paciente, data, procedimento e valor autorizado.</p>}
            <div className="max-h-72 overflow-auto rounded-xl border border-border">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-muted text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                  <tr>
                    <th className={TH}>Data</th>
                    <th className={TH}>Paciente</th>
                    <th className={TH}>Procedimento</th>
                    <th className={`${TH} text-right`}>Valor</th>
                    <th className={TH}>Conferência</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {(hospitalId ? casados : itens.map((i) => ({ ...i, cirurgia_id: null }))).map((i, k) => {
                    const candidatas = estado.cirurgias.filter((c) => c.hospital_id === hospitalId && c.data === i.data
                      && c.paciente.trim().toLowerCase() === i.paciente.trim().toLowerCase()
                      && (!c.procedimento || c.procedimento.trim().toLowerCase() === i.procedimento.trim().toLowerCase())
                      && (!c.registro || !i.registro || c.registro.trim().toLowerCase() === i.registro.trim().toLowerCase()));
                    const unica = candidatas.length === 1 ? candidatas[0] : undefined;
                    return <tr key={k}>
                      <td className={`${TD} whitespace-nowrap`}>{dataBr(i.data)}</td>
                      <td className={`${TD} whitespace-nowrap font-medium`}>{i.paciente}</td>
                      <td className={TD}>{i.procedimento}</td>
                      <td className={`${TD} whitespace-nowrap text-right`}>{brl(i.valor)}</td>
                      <td className={TD}>
                        {!ItemDemonstrativoSchema.safeParse(i).success ? <Selo cor="amarelo">Informações insuficientes</Selo>
                          : !hospitalId ? null
                          : candidatas.length > 1 ? <Selo cor="amarelo">Correspondência ambígua</Selo>
                          : unica?.demonstrativo_id ? <Selo cor="amarelo">Cirurgia já conciliada</Selo>
                          : unica && unica.valor != null && i.valor != null && Math.abs(unica.valor - i.valor) > 0.005
                            ? <Selo cor="amarelo">Divergência de valores</Selo>
                          : i.cirurgia_id ? <Selo cor="verde">Bate com a sua lista</Selo>
                          : <Selo cor="azul">Cirurgia não cadastrada</Selo>}
                      </td>
                    </tr>;
                  })}
                </tbody>
              </table>
            </div>
            {itensValidos && hospitalId && casados.some((i) => !i.cirurgia_id) && (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={criarFaltantes} onChange={(e) => setCriarFaltantes(e.target.checked)} />
                Criar as cirurgias faltantes com os dados do demonstrativo
              </label>
            )}
            {deFora.length > 0 && (
              <div className="rounded-xl bg-red-500/10 px-3 py-2 text-red-800 dark:text-red-200">
                <p className="font-medium">
                  {deFora.length} {deFora.length === 1 ? 'cirurgia desta competência sem vínculo' : 'cirurgias desta competência sem vínculo'}
                </p>
                <ul className="mt-1 list-disc pl-5">
                  {deFora.slice(0, 8).map((c) => (
                    <li key={c.id}>
                      {dataBr(c.data)}: {c.paciente}
                      {c.procedimento && `, ${c.procedimento}`}
                      {c.valor != null && ` (${brl(c.valor)})`}
                    </li>
                  ))}
                </ul>
                <p className="mt-1 text-xs">Um demonstrativo parcial ou complementar não comprova o fechamento da competência.</p>
              </div>
            )}
            <div className="flex justify-end">
              <Botao ocupado={salvando} desabilitado={!hospitalId || !recebido || !itensValidos} onClick={salvar}>
                Salvar demonstrativo
              </Botao>
            </div>
          </>
        )}
      </div>

      <CompradorImportDialog
        open={importar}
        onClose={() => setImportar(false)}
        titulo="Importar demonstrativo"
        onImported={(t) => setTexto((atual) => (atual.trim() ? `${atual}\n\n${t}` : t))}
      />
    </Janela>
  );
}

/** Cobrança direta: o paciente paga na hora (anestesista, particular). Registrar e pedir a nota é um passo só. */
function NovaCobrancaDireta({ estado, hoje, enviar, onFechar }: PropsDaAba & { onFechar: () => void }) {
  const [f, setF] = useState({
    hospital_id: estado.hospitais[0]?.id ?? '',
    data: hoje,
    paciente: '',
    procedimento: '',
    valor: '',
    pagador_nome: '',
    pagador_documento: '',
    pagador_contato: '',
    pedir_nota: estado.integracoes.email_envio && !!estado.config.contador_email,
  });
  const [salvando, setSalvando] = useState(false);
  const campo = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const valor = lerNumero(f.valor);
  const pronto = !!f.hospital_id && !!f.data && !!f.paciente.trim() && valor != null && valor > 0;

  async function salvar() {
    setSalvando(true);
    const r = await enviar<{ nota_pedida: boolean; aviso: string | null }>('POST', '/direto', { ...f, valor });
    setSalvando(false);
    if (!r) return;
    if (r.aviso) toast.error(r.aviso);
    else toast.success(r.nota_pedida ? 'Cobrança registrada e nota pedida ao contador.' : 'Cobrança registrada.');
    onFechar();
  }

  return (
    <Janela titulo="Cobrança direta" onFechar={onFechar}>
      <div className="grid gap-3 text-sm sm:grid-cols-2">
        <p className="text-muted-foreground sm:col-span-2">Para quando o paciente paga na hora. Informe quem paga (é o nome que sai na nota) e o sistema já pede a nota ao contador.</p>
        <label>
          <span className={ROTULO}>Hospital</span>
          <select value={f.hospital_id} onChange={campo('hospital_id')} className={CAMPO}>
            {estado.hospitais.map((h) => (
              <option key={h.id} value={h.id}>
                {h.nome}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className={ROTULO}>Data</span>
          <input type="date" value={f.data} onChange={campo('data')} className={CAMPO} />
        </label>
        <label>
          <span className={ROTULO}>Paciente (iniciais)</span>
          <input value={f.paciente} onChange={campo('paciente')} className={CAMPO} />
        </label>
        <label>
          <span className={ROTULO}>Valor (R$)</span>
          <input value={f.valor} onChange={campo('valor')} inputMode="decimal" className={CAMPO} />
        </label>
        <label className="sm:col-span-2">
          <span className={ROTULO}>Procedimento</span>
          <input value={f.procedimento} onChange={campo('procedimento')} placeholder="ex.: anestesia para cesariana" className={CAMPO} />
        </label>
        <label>
          <span className={ROTULO}>Quem paga (nome para a nota)</span>
          <input value={f.pagador_nome} onChange={campo('pagador_nome')} className={CAMPO} />
        </label>
        <label>
          <span className={ROTULO}>CPF ou CNPJ de quem paga</span>
          <input value={f.pagador_documento} onChange={campo('pagador_documento')} inputMode="numeric" className={CAMPO} />
        </label>
        <label className="sm:col-span-2">
          <span className={ROTULO}>WhatsApp ou e-mail de quem paga (para enviar a nota e o Pix)</span>
          <input value={f.pagador_contato} onChange={campo('pagador_contato')} className={CAMPO} />
        </label>
        <label className="flex items-center gap-2 sm:col-span-2">
          <input type="checkbox" checked={f.pedir_nota} disabled={!estado.integracoes.email_envio} onChange={(e) => setF({ ...f, pedir_nota: e.target.checked })} />
          Pedir a nota ao contador agora, por e-mail
          {!estado.config.contador_email && <span className="text-xs text-amber-700 dark:text-amber-300">(cadastre o e-mail do contador)</span>}
        </label>
        <div className="flex justify-end sm:col-span-2">
          <Botao ocupado={salvando} desabilitado={!pronto} onClick={salvar}>
            Registrar cobrança
          </Botao>
        </div>
      </div>
    </Janela>
  );
}
