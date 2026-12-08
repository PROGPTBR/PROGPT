'use client';

import { cloneElement, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactElement } from 'react';
import { ArrowLeft, ArrowRight, Building2, Check, FileUp, Hospital as IconeHospital, Landmark, Paperclip, Trash2, TriangleAlert, UserRound, Users } from 'lucide-react';
import { toast } from 'sonner';

import { avisoDocumentosPendentes, BANCOS, DOCUMENTOS_DE_PARTIDA, documentosDePartida, faltaNoInicio, podeLerDocumentoParaImportacao, type DocumentosDoInicio } from '@/lib/medico/inicio';
import { TIPO_DE_DOCUMENTO_LABEL, type EstadoMedico, type Hospital, type MedicoConfig, type TipoDeDocumento } from '@/lib/medico/types';
import { Botao, CAMPO, chamar, Info, ROTULO } from './ui';
import { ProcessarOriginais } from './ProcessarOriginais';
import { CampoCnpj } from './CampoCnpj';
import { cnpjPreenchidoInvalido } from '@/lib/medico/identificacao-fiscal';

// Formulário de início (sub-projeto 117): uma pergunta por tela. O médico já
// tem a conta; aqui ele responde só o que a 2B Supply não sabe. Cada passo
// grava ao avançar, então fechar o celular no meio não perde nada.

type Passo = { id: string; titulo: string; icone: React.ComponentType<{ className?: string }> };
const PASSOS: Passo[] = [
  { id: 'voce', titulo: 'Você', icone: UserRound },
  { id: 'empresa', titulo: 'Empresa e contador', icone: Building2 },
  { id: 'hospitais', titulo: 'Hospitais', icone: IconeHospital },
  { id: 'banco', titulo: 'Banco', icone: Landmark },
  { id: 'documentos', titulo: 'Documentos', icone: FileUp },
  { id: 'equipe', titulo: 'Quem opera', icone: Users },
];

const ACEITA = '.pdf,.xml,.xlsx,.xls,.docx,.csv,.ofx,.txt,image/*';
const HOSPITAL_VAZIO = { nome: '', email: '', cnpj: '', prazo: '30', meses: '2', dia: '10' };
const AVISO_ADIAMENTO = 'Os documentos pendentes ainda não alimentarão os indicadores financeiros. Os originais ficam guardados e você pode retomar pela aba Documentos. Deseja concluir os documentos depois?';

export function FormularioDeInicio({ estadoInicial }: { estadoInicial: EstadoMedico }) {
  const [estado, setEstado] = useState(estadoInicial);
  const [config, setConfig] = useState<MedicoConfig>(estadoInicial.config);
  const cnpjGravado = useRef(estadoInicial.config.empresa_cnpj);
  const cnpjEmpresaInvalido = cnpjPreenchidoInvalido(config.empresa_cnpj);
  const [passo, setPasso] = useState(0);
  const [salvando, setSalvando] = useState(false);
  const [hospital, setHospital] = useState(HOSPITAL_VAZIO);
  const [erroHospital, setErroHospital] = useState('');
  const [documentosInicio, setDocumentosInicio] = useState<DocumentosDoInicio | null>(null);
  const [conferindoDocumentos, setConferindoDocumentos] = useState(false);
  const [erroDocumentos, setErroDocumentos] = useState('');
  const [uploads, setUploads] = useState(0);
  const [documentosAdiados, setDocumentosAdiados] = useState(false);
  const consultaDocumentos = useRef(0);
  const hospitalPreenchido = Object.keys(HOSPITAL_VAZIO).some((chave) =>
    hospital[chave as keyof typeof HOSPITAL_VAZIO] !== HOSPITAL_VAZIO[chave as keyof typeof HOSPITAL_VAZIO]);
  const faltam = useMemo(() => faltaNoInicio({ ...estado, config }), [estado, config]);
  const fim = passo === PASSOS.length;
  const pendentes = documentosInicio?.pendentes.length ?? 0;
  const formatoPendente = estado.documentos.some((d) => documentosInicio?.pendentes.includes(d.id) && !podeLerDocumentoParaImportacao(d));
  const liberadoDocumentos = documentosInicio !== null && !conferindoDocumentos && uploads === 0 && !erroDocumentos;

  const conferirDocumentos = useCallback(async () => {
    const consulta = ++consultaDocumentos.current;
    setConferindoDocumentos(true);
    setErroDocumentos('');
    const r = await chamar<DocumentosDoInicio>('GET', '/inicio');
    if (consulta === consultaDocumentos.current) {
      setConferindoDocumentos(false);
      if (r.ok) setDocumentosInicio(r.dados);
      else setErroDocumentos(r.mensagem);
    }
    return r.ok ? r.dados : null;
  }, []);

  useEffect(() => {
    if (passo === 4) void conferirDocumentos();
  }, [passo, conferirDocumentos]);

  async function recarregar() {
    const r = await chamar<EstadoMedico>('GET', '');
    if (r.ok) setEstado(r.dados);
    if (passo === 4) await conferirDocumentos();
  }

  /** Grava a config atual e anda um passo. */
  async function avancar(adiarDocumentos = false, adiarCnpj = false) {
    if (passo === 1 && cnpjEmpresaInvalido && !adiarCnpj) return;
    setSalvando(true);
    if (passo === 4) {
      const r = await chamar<DocumentosDoInicio>('POST', '/inicio', {
        acao: 'avancar_documentos', confirmarDocumentosDepois: adiarDocumentos || undefined,
      });
      setSalvando(false);
      if (!r.ok) {
        toast.error(r.mensagem);
        await recarregar();
        return;
      }
      setDocumentosInicio(r.dados);
      setDocumentosAdiados(adiarDocumentos && r.dados.pendentes.length > 0);
      setPasso((p) => p + 1);
      window.scrollTo?.({ top: 0 });
      return;
    }
    if (passo === 2 && hospitalPreenchido && !await adicionarHospital()) {
      setSalvando(false);
      return;
    }
    const dados: Record<string, unknown> = { ...config };
    for (const k of ['inicio_status', 'inicio_em', 'grupo_jid', 'grupo_nome']) delete dados[k];
    if (cnpjEmpresaInvalido || adiarCnpj) delete dados.empresa_cnpj;
    const r = await chamar('PUT', '/inicio', dados);
    setSalvando(false);
    if (!r.ok) return void toast.error(r.mensagem);
    if (adiarCnpj) setConfig((atual) => ({ ...atual, empresa_cnpj: cnpjGravado.current }));
    else if (!cnpjEmpresaInvalido) cnpjGravado.current = config.empresa_cnpj;
    setPasso((p) => p + 1);
    window.scrollTo?.({ top: 0 });
  }

  async function adicionarHospital() {
    setErroHospital('');
    if (cnpjPreenchidoInvalido(hospital.cnpj)) return false;
    const nome = hospital.nome.trim();
    const email = hospital.email.trim();
    if (nome.length < 2 || nome.length > 120) {
      setErroHospital('Informe o nome do hospital, com 2 a 120 caracteres.');
      return false;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) {
      setErroHospital('Informe um e-mail principal válido para o hospital.');
      return false;
    }
    const prazo = Number(hospital.prazo), meses = Number(hospital.meses), dia = Number(hospital.dia);
    if (![hospital.prazo, hospital.meses, hospital.dia].every((valor) => /^\d+$/.test(valor)) ||
        prazo < 0 || prazo > 365 || meses < 1 || meses > 6 || dia < 1 || dia > 28) {
      setErroHospital('Informe um prazo de 0 a 365 dias e um ciclo de 1 a 6 meses, com dia de 1 a 28.');
      return false;
    }
    const r = await chamar<{ hospital: Hospital }>('POST', '/hospitais', {
      nome, email, cnpj: hospital.cnpj || undefined, prazo_pagamento_dias: prazo, demonstrativo_meses: meses, demonstrativo_dia: dia,
    });
    if (!r.ok || !r.dados?.hospital) {
      setErroHospital(r.ok ? 'Não foi possível confirmar o cadastro do hospital. Atualize a página antes de tentar novamente.' : r.mensagem);
      return false;
    }
    setEstado((atual) => ({ ...atual, hospitais: [...atual.hospitais, r.dados.hospital] }));
    setHospital(HOSPITAL_VAZIO);
    return true;
  }

  async function fechar(acao: 'concluir' | 'pular') {
    setSalvando(true);
    const resumo = await conferirDocumentos();
    if (!resumo) {
      setSalvando(false);
      return void toast.error('Não foi possível conferir os documentos. Tente novamente.');
    }
    const precisaAdiar = resumo.pendentes.length > 0;
    if (precisaAdiar && !documentosAdiados && !window.confirm(AVISO_ADIAMENTO)) {
      setSalvando(false);
      return;
    }
    const r = await chamar('POST', '/inicio', { acao, confirmarDocumentosDepois: precisaAdiar || undefined });
    setSalvando(false);
    if (!r.ok) return void toast.error(r.mensagem);
    window.location.href = '/area-medica';
  }

  const campo = (k: keyof MedicoConfig) => ({ value: String(config[k] ?? ''), onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setConfig({ ...config, [k]: e.target.value }), className: CAMPO });

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pb-16 sm:px-6 lg:pt-10">
      {/* Progresso */}
      <ol className="mb-6 flex items-center gap-1.5" aria-label="Progresso">
        {PASSOS.map((p, i) => (
          <li key={p.id} className={`h-1.5 flex-1 rounded-full ${i < passo || fim ? 'bg-medico' : i === passo ? 'bg-medico/50' : 'bg-neutral-200'}`} title={p.titulo} />
        ))}
      </ol>

      {!fim && (
        <header className="mb-5">
          <p className="text-xs font-medium uppercase tracking-wider text-medico">
            Passo {passo + 1} de {PASSOS.length}
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">{PASSOS[passo]!.titulo}</h1>
        </header>
      )}

      {passo === 0 && (
        <Tela intro="Sua conta já está criada. Agora precisamos de poucas respostas, só o que a 2B Supply não sabe. Leva uns 5 minutos e você pode parar e voltar depois.">
          <p className="text-sm text-muted-foreground">Confira o que a equipe já preencheu e complete o que faltar.</p>
          <L rotulo="Seu nome, como assina">
            <input {...campo('medico_nome')} placeholder="Dr. ..." />
          </L>
          <div className="grid gap-3 sm:grid-cols-2">
            <L rotulo="CRM">
              <input {...campo('crm')} placeholder="CRM/RJ 00000" />
            </L>
            <L rotulo="Especialidade">
              <input {...campo('especialidade')} placeholder="Cirurgia geral" />
            </L>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <L rotulo="WhatsApp" ajuda="É para onde vão o resumo da manhã e o lembrete da agenda. Só você recebe.">
              <input {...campo('whatsapp_numero')} inputMode="tel" placeholder="(21) 9 9999-9999" />
            </L>
            <L rotulo="E-mail para respostas" ajuda="Quando o sistema manda um e-mail em seu nome ao contador ou ao hospital, a resposta volta para este endereço.">
              <input {...campo('medico_email')} type="email" placeholder="voce@..." />
            </L>
          </div>
        </Tela>
      )}

      {passo === 1 && (
        <Tela intro="A nota fiscal sai da sua empresa. O pedido de nota vai para o contador, já com o valor e o tomador.">
          <L rotulo="Razão social da empresa">
            <input {...campo('empresa_nome')} placeholder="Nome Sobrenome Serviços Médicos Ltda" />
          </L>
          <CampoCnpj rotulo="CNPJ da empresa (opcional)" valor={config.empresa_cnpj}
            alterar={(empresa_cnpj) => setConfig({ ...config, empresa_cnpj })} />
          {cnpjEmpresaInvalido && <Botao tipo="secundario" desabilitado={salvando} onClick={() => void avancar(false, true)}>Regularizar CNPJ depois</Botao>}
          <div className="grid gap-3 sm:grid-cols-2">
            <L rotulo="Nome do contador">
              <input {...campo('contador_nome')} />
            </L>
            <L rotulo="E-mail do contador" ajuda="O pedido de nota sai sozinho para este e-mail, sem nome de paciente.">
              <input {...campo('contador_email')} type="email" />
            </L>
          </div>
        </Tela>
      )}

      {passo === 2 && (
        <Tela intro="Um por um, os hospitais onde você opera. O ciclo de cada um é o que o sistema usa para saber quando uma cirurgia ficou de fora.">
          <Hospitais hospitais={estado.hospitais.filter((h) => !h.exemplo)} recarregar={recarregar}
            novo={hospital} setNovo={(novo) => { setHospital(novo); setErroHospital(''); }} erro={erroHospital}
            salvando={salvando} adicionar={async () => {
              setSalvando(true);
              await adicionarHospital();
              setSalvando(false);
            }} />
        </Tela>
      )}

      {passo === 3 && (
        <Tela intro="Se quiser, informe onde o pagamento do hospital cai. Você pode completar esta etapa depois.">
          <L rotulo="Banco">
            <select {...campo('banco_nome')}>
              <option value="">Escolha...</option>
              {BANCOS.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </L>
          {config.banco_nome === 'BTG Pactual' && <p className="rounded-2xl bg-medico/5 p-3 text-sm">O BTG Empresas tem ligação direta: depois que a equipe cadastrar, você autoriza em um clique dentro do app do banco. Até lá, o extrato do mês já resolve a conciliação.</p>}
          {config.banco_nome && config.banco_nome !== 'BTG Pactual' && <p className="rounded-2xl bg-neutral-100 p-3 text-sm">Para este banco, a conciliação é pelo extrato (OFX ou CSV) que você sobe no app. A equipe avalia a ligação direta.</p>}
          <L rotulo="Chave Pix (opcional)" ajuda="Vai junto da nota ao paciente que paga direto a você.">
            <input {...campo('chave_pix')} />
          </L>
        </Tela>
      )}

      {passo === 4 && (
        <Tela intro="Anexe a planilha de cirurgias e o demonstrativo do hospital. Confira a prévia das cirurgias antes de importar o demonstrativo. Você pode retomar pela aba Documentos.">
          <fieldset disabled={salvando || !liberadoDocumentos} className="w-full min-w-0 space-y-4">
            <Documentos documentos={estado.documentos} recarregar={recarregar} alterarUploads={(delta) => setUploads((q) => q + delta)} />
            <ProcessarOriginais documentos={estado.documentos} hospitais={estado.hospitais}
              importacoes={estado.importacoes ?? []} recarregar={recarregar} automatico={liberadoDocumentos}
              pendentesDoInicio={documentosInicio?.pendentes} previaCompacta />
          </fieldset>
          <div aria-live="polite" className="empty:hidden">
            {uploads > 0 || conferindoDocumentos ? <p className="rounded-2xl bg-muted/50 px-4 py-3 text-sm text-muted-foreground">Conferindo os arquivos anexados…</p>
              : erroDocumentos ? (
                <div className="space-y-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
                  <p>{erroDocumentos}</p>
                  <Botao tipo="secundario" onClick={() => void recarregar()}>Conferir situação novamente</Botao>
                </div>
              ) : pendentes > 0 ? (
                <div className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-relaxed text-amber-900">
                  <TriangleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
                  <div className="min-w-0 space-y-1">
                    <p>{avisoDocumentosPendentes(pendentes)}</p>
                    {formatoPendente && <p className="text-xs">Alguns arquivos pendentes estão em um formato sem leitura automática. Use XLSX ou PDF com texto para importar, ou deixe a conferência para depois.</p>}
                  </div>
                </div>
              ) : documentosInicio?.total === 0 ? <p className="rounded-2xl bg-muted/50 px-4 py-3 text-sm text-muted-foreground">Nenhuma planilha de cirurgias ou demonstrativo foi anexado. Você pode continuar e enviar os arquivos depois para alimentar os indicadores financeiros.</p>
              : documentosInicio && <p className="text-sm text-emerald-800">Todos os documentos que exigem importação foram conferidos.</p>}
          </div>
        </Tela>
      )}

      {passo === 5 && (
        <Tela intro="Se a secretária é quem vai lançar as cirurgias e conferir os demonstrativos, a equipe cria um acesso para ela.">
          <div className="grid gap-3 sm:grid-cols-2">
            <L rotulo="Nome da secretária (opcional)">
              <input {...campo('secretaria_nome')} />
            </L>
            <L rotulo="WhatsApp ou e-mail dela">
              <input {...campo('secretaria_contato')} />
            </L>
          </div>
        </Tela>
      )}

      {fim && (
        <div className="rounded-3xl bg-white p-6 ring-1 ring-black/[0.06] sm:p-8">
          <span className={`grid h-12 w-12 place-items-center rounded-full ${faltam.length === 0 ? 'bg-emerald-500 text-white' : 'bg-amber-100 text-amber-700'}`}>
            <Check className="h-6 w-6" aria-hidden />
          </span>
          <h1 className="mt-4 text-2xl font-semibold tracking-tight">{faltam.length === 0 && !documentosAdiados ? 'Cadastro pronto' : 'Quase lá'}</h1>
          {documentosAdiados && <p className="mt-2 text-sm text-muted-foreground">Retome os documentos pela aba Documentos. Os arquivos pendentes ainda não alimentam os indicadores financeiros.</p>}
          {faltam.length > 0 ? (
            <>
              <p className="mt-2 text-sm text-muted-foreground">Ainda falta:</p>
              <ul className="mt-2 space-y-1 text-sm">
                {faltam.map((f) => (
                  <li key={f.id} className="flex items-center gap-2">
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-500" /> {f.titulo}
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-sm text-muted-foreground">Pode voltar e completar, ou entrar no app agora e terminar depois pelos primeiros passos.</p>
            </>
          ) : (
            <p className="mt-2 text-sm text-muted-foreground">Os arquivos guardados e as conferências pendentes ficam disponíveis na aba Documentos.</p>
          )}
          <div className="mt-6 flex flex-wrap gap-2">
            <Botao tipo="secundario" onClick={() => setPasso(0)}>
              <ArrowLeft className="h-4 w-4" aria-hidden /> Revisar
            </Botao>
            {faltam.length === 0 ? (
              <Botao ocupado={salvando} onClick={() => void fechar('concluir')}>
                Entrar no app <ArrowRight className="h-4 w-4" aria-hidden />
              </Botao>
            ) : (
              <Botao ocupado={salvando} onClick={() => void fechar('pular')}>
                Entrar e terminar depois <ArrowRight className="h-4 w-4" aria-hidden />
              </Botao>
            )}
          </div>
        </div>
      )}

      {!fim && (
        <div role="group" aria-label="Ações da etapa" className="mt-6 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-3 sm:gap-x-3">
          <button type="button" disabled={salvando} onClick={() => (passo === 0 ? void fechar('pular') : setPasso(passo - 1))} className="col-start-1 row-start-1 min-h-10 text-sm font-medium text-muted-foreground hover:text-foreground">
            {passo === 0 ? 'Responder depois' : 'Voltar'}
          </button>
          {passo === 4 && pendentes > 0 && (
            <div className="col-span-3 row-start-2 justify-self-end min-[520px]:col-span-1 min-[520px]:col-start-2 min-[520px]:row-start-1">
              <Botao tipo="secundario" desabilitado={!liberadoDocumentos || salvando}
                onClick={() => { if (window.confirm(AVISO_ADIAMENTO)) void avancar(true); }}>Concluir documentos depois</Botao>
            </div>
          )}
          <div className="col-start-3 row-start-1 justify-self-end">
            <Botao ocupado={salvando} desabilitado={(passo === 1 && cnpjEmpresaInvalido)
              || (passo === 2 && cnpjPreenchidoInvalido(hospital.cnpj))
              || (passo === 4 && (!liberadoDocumentos || pendentes > 0))} onClick={() => void avancar()}>
              {passo === PASSOS.length - 1 ? 'Revisar' : 'Continuar'} <ArrowRight className="h-4 w-4" aria-hidden />
            </Botao>
          </div>
        </div>
      )}
    </div>
  );
}

function Tela({ intro, children }: { intro: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 space-y-4 rounded-3xl bg-white p-5 ring-1 ring-black/[0.06] sm:p-6">
      <p className="text-sm leading-relaxed text-neutral-700">{intro}</p>
      {children}
    </div>
  );
}

function L({ rotulo, ajuda, children }: { rotulo: string; ajuda?: string; children: ReactElement<{ id?: string }> }) {
  const id = useId();
  return (
    <div>
      <span className={`${ROTULO} flex items-center gap-1`}>
        <label htmlFor={id}>{rotulo}</label>
        {ajuda && <Info>{ajuda}</Info>}
      </span>
      {cloneElement(children, { id })}
    </div>
  );
}

// --- Hospitais -------------------------------------------------------------

function Hospitais({ hospitais, recarregar, novo, setNovo, salvando, erro, adicionar }: {
  hospitais: Hospital[];
  recarregar: () => Promise<void>;
  novo: typeof HOSPITAL_VAZIO;
  setNovo: (novo: typeof HOSPITAL_VAZIO) => void;
  salvando: boolean;
  erro: string;
  adicionar: () => Promise<void>;
}) {
  async function remover(h: Hospital) {
    if (!window.confirm(`Tirar ${h.nome}?`)) return;
    const r = await chamar('DELETE', `/hospitais/${h.id}`);
    if (!r.ok) return void toast.error(r.mensagem);
    await recarregar();
  }

  return (
    <div className="space-y-4">
      {hospitais.length > 0 && (
        <ul className="divide-y divide-border rounded-2xl border border-border">
          {hospitais.map((h) => (
            <li key={h.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{h.nome}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {h.email || 'sem e-mail'} · paga em {h.prazo_pagamento_dias} dias · demonstrativo até dia {h.demonstrativo_dia ?? 10} do {h.demonstrativo_meses ?? 2}º mês
                </span>
              </span>
              <button type="button" disabled={salvando} onClick={() => void remover(h)} aria-label={`Tirar ${h.nome}`} className="rounded-full p-2 text-neutral-400 hover:bg-neutral-100 hover:text-red-600">
                <Trash2 className="h-4 w-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <fieldset disabled={salvando} className="space-y-3 rounded-2xl bg-neutral-50 p-4">
        <p className="text-sm font-medium">{hospitais.length === 0 ? 'Primeiro hospital' : 'Mais um hospital'}</p>
        <L rotulo="Nome do hospital">
          <input value={novo.nome} onChange={(e) => setNovo({ ...novo, nome: e.target.value })} className={CAMPO} />
        </L>
        <L rotulo="E-mail principal" ajuda="Usado quando o hospital não tem um destinatário específico cadastrado.">
          <input type="email" value={novo.email} onChange={(e) => setNovo({ ...novo, email: e.target.value })} className={CAMPO} />
        </L>
        <CampoCnpj rotulo="CNPJ do hospital (opcional)" valor={novo.cnpj} alterar={(cnpj) => setNovo({ ...novo, cnpj })} />
        <div className="grid grid-cols-3 gap-2">
          <L rotulo="Paga em (dias)" ajuda="Depois de receber a nota, em quantos dias o hospital costuma pagar.">
            <input value={novo.prazo} onChange={(e) => setNovo({ ...novo, prazo: e.target.value })} inputMode="numeric" className={CAMPO} />
          </L>
          <L rotulo="Demonstrativo até dia" ajuda="O demonstrativo das cirurgias de um mês chega até este dia...">
            <input value={novo.dia} onChange={(e) => setNovo({ ...novo, dia: e.target.value })} inputMode="numeric" className={CAMPO} />
          </L>
          <L rotulo="do ...º mês seguinte" ajuda="...do mês seguinte (1) ou do segundo mês seguinte (2), que é o mais comum.">
            <input value={novo.meses} onChange={(e) => setNovo({ ...novo, meses: e.target.value })} inputMode="numeric" className={CAMPO} />
          </L>
        </div>
        <Botao tipo="secundario" ocupado={salvando} desabilitado={novo.nome.trim().length < 2 || cnpjPreenchidoInvalido(novo.cnpj)} onClick={adicionar}>
          Adicionar hospital
        </Botao>
        <p className="text-xs text-muted-foreground">Continuar também salva os dados preenchidos neste formulário.</p>
        {erro && <p role="alert" className="text-sm text-red-700">{erro}</p>}
      </fieldset>
    </div>
  );
}

// --- Documentos ------------------------------------------------------------

function Documentos({ documentos, recarregar, alterarUploads }: {
  documentos: EstadoMedico['documentos'];
  recarregar: () => Promise<void>;
  alterarUploads: (delta: number) => void;
}) {
  const contagem = documentosDePartida(documentos);
  return (
    <ul className="space-y-3">
      {DOCUMENTOS_DE_PARTIDA.map((d) => (
        <li key={d.tipo} className="rounded-2xl border border-border p-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">
                {d.titulo} {d.obrigatorio ? <span className="text-xs font-normal text-amber-700">obrigatório</span> : <span className="text-xs font-normal text-muted-foreground">se tiver</span>}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">{d.porque}</p>
            </div>
            {(contagem[d.tipo] ?? 0) > 0 && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800">
                <Check className="h-3 w-3" aria-hidden /> {contagem[d.tipo]}
              </span>
            )}
          </div>
          <Anexo tipo={d.tipo} recarregar={recarregar} alterarUploads={alterarUploads} />
          {documentos.filter((x) => x.tipo === d.tipo).length > 0 && (
            <ul className="mt-2 space-y-0.5 text-xs text-muted-foreground">
              {documentos
                .filter((x) => x.tipo === d.tipo)
                .map((x) => (
                  <li key={x.id} className="truncate">
                    {x.nome}
                  </li>
                ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

function Anexo({ tipo, recarregar, alterarUploads }: {
  tipo: TipoDeDocumento;
  recarregar: () => Promise<void>;
  alterarUploads: (delta: number) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [enviando, setEnviando] = useState(false);

  async function receber(lista: FileList | null) {
    const arquivos = [...(lista ?? [])].slice(0, 10);
    if (arquivos.length === 0) return;
    setEnviando(true);
    alterarUploads(1);
    try {
      let ok = 0;
      for (const arquivo of arquivos) {
        const fd = new FormData();
        fd.set('arquivo', arquivo);
        fd.set('tipo', tipo);
        try {
          const res = await fetch('/api/medico/documentos', { method: 'POST', body: fd });
          const dados = (await res.json().catch(() => ({}))) as { message?: string };
          if (res.ok) ok += 1;
          else toast.error(`${arquivo.name}: ${dados.message ?? 'não foi possível guardar.'}`);
        } catch {
          toast.error(`${arquivo.name}: sem conexão.`);
        }
      }
      if (ok > 0) {
        toast.success(`${TIPO_DE_DOCUMENTO_LABEL[tipo]}: ${ok === 1 ? 'arquivo guardado' : `${ok} arquivos guardados`}.`);
        await recarregar();
      }
    } finally {
      if (input.current) input.current.value = '';
      setEnviando(false);
      alterarUploads(-1);
    }
  }

  return (
    <div className="mt-2">
      <Botao tipo="secundario" ocupado={enviando} onClick={() => input.current?.click()}>
        <Paperclip className="h-4 w-4" aria-hidden /> Anexar
      </Botao>
      <input ref={input} type="file" accept={ACEITA} multiple className="hidden" onChange={(e) => void receber(e.target.files)} />
    </div>
  );
}
