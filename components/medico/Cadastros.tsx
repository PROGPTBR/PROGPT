'use client';

import { useState } from 'react';
import { ChevronDown, CircleCheck, CircleMinus, CircleX, ClipboardList, FileQuestionMark, Plus, Trash2 } from 'lucide-react';

import { lerRegua, reguaDo, reguaTexto } from '@/lib/medico/regua';
import { normalizarDocumento } from '@/lib/medico/documento-leitura';
import type { EstadoMedico, Hospital } from '@/lib/medico/types';
import { cnpjPreenchidoInvalido } from '@/lib/medico/identificacao-fiscal';
import { resumoDoHospital } from '@/lib/medico/prontidao-hospital';
import { CampoCnpj } from './CampoCnpj';
import { Botao, CAMPO, CARTAO, ROTULO, type PropsDaAba, Info } from './ui';

function SeloDoChecklist({ status }: { status: string }) {
  const [Icone, cor] = status === 'Inválido'
    ? [CircleX, 'bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-200']
    : status === 'Ausente' || status === 'Sem autorização'
      ? [CircleMinus, 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200']
      : /^(Sem comprovação|Previsão cadastral)/.test(status)
        ? [FileQuestionMark, 'bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-200']
        : [CircleCheck, 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200'];
  return <span className={`inline-flex max-w-full items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium ${cor}`}>
    <Icone className="h-4 w-4 shrink-0" aria-hidden="true" />
    {status}
  </span>;
}

// Cadastros: os hospitais onde o médico opera, o contador que emite as notas
// e o nome que assina os e-mails.

export function Cadastros({ estado, enviar }: PropsDaAba) {
  const [config, setConfig] = useState(estado.config);
  const [salvando, setSalvando] = useState(false);
  const [novo, setNovo] = useState({ nome: '', email: '', prazo: '30', cnpj: '' });
  const [criando, setCriando] = useState(false);
  const cnpjInvalido = cnpjPreenchidoInvalido(config.empresa_cnpj);

  async function salvarConfig() {
    if (cnpjInvalido && config.empresa_cnpj !== estado.config.empresa_cnpj) return;
    setSalvando(true);
    const { medico_nome, contador_nome, contador_email, empresa_nome, empresa_cnpj, crm, especialidade, contato } = config;
    await enviar('PUT', '/config', { medico_nome, contador_nome, contador_email, empresa_nome,
      empresa_cnpj: cnpjInvalido ? undefined : empresa_cnpj, crm, especialidade, contato }, 'Dados salvos.');
    setSalvando(false);
  }

  async function criar() {
    if (cnpjPreenchidoInvalido(novo.cnpj)) return;
    setCriando(true);
    const ok = await enviar('POST', '/hospitais', { nome: novo.nome, email: novo.email, cnpj: novo.cnpj, prazo_pagamento_dias: Number(novo.prazo) || 30 }, 'Hospital cadastrado.');
    setCriando(false);
    if (ok) setNovo({ nome: '', email: '', prazo: '30', cnpj: '' });
  }

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <section className={CARTAO}>
        <h2 className="text-base font-semibold flex items-center gap-1">Hospitais <Info>O prazo cadastrado serve para prever pagamentos. O vencimento contratual é confirmado em cada nota.</Info></h2>
        <ul className="mt-3 space-y-2">
          {estado.hospitais.map((h) => (
            <LinhaDoHospital key={h.id} h={h} estado={estado} enviar={enviar} homonimo={estado.hospitais.some((outro) =>
              outro.id !== h.id && !outro.exemplo && !h.exemplo && normalizarDocumento(outro.nome) === normalizarDocumento(h.nome))} />
          ))}
        </ul>
        <div className="mt-4 grid gap-2 rounded-xl border border-dashed border-border p-3 sm:grid-cols-6">
          <label className="sm:col-span-2">
            <span className={ROTULO}>Nome do hospital</span>
            <input value={novo.nome} onChange={(e) => setNovo({ ...novo, nome: e.target.value })} className={CAMPO} />
          </label>
          <label className="sm:col-span-3">
            <span className={ROTULO}>E-mail do faturamento</span>
            <input type="email" value={novo.email} onChange={(e) => setNovo({ ...novo, email: e.target.value })} className={CAMPO} />
          </label>
          <label>
            <span className={ROTULO}>Prazo (dias)</span>
            <input value={novo.prazo} onChange={(e) => setNovo({ ...novo, prazo: e.target.value })} inputMode="numeric" className={CAMPO} />
          </label>
          <CampoCnpj className="sm:col-span-6" rotulo="CNPJ do novo hospital (opcional)" valor={novo.cnpj} alterar={(cnpj) => setNovo({ ...novo, cnpj })} />
          <div className="sm:col-span-6">
            <Botao ocupado={criando} desabilitado={novo.nome.trim().length < 2 || cnpjPreenchidoInvalido(novo.cnpj)} onClick={criar}>
              <Plus className="h-4 w-4" aria-hidden /> Cadastrar hospital
            </Botao>
          </div>
        </div>
      </section>

      <section className={CARTAO}>
        <h2 className="text-base font-semibold flex items-center gap-1">Contador e assinatura <Info>Usados nos e-mails prontos: o pedido de nota vai para o contador e o seu nome assina as mensagens.</Info></h2>
        <div className="mt-3 grid gap-3">
          <label>
            <span className={ROTULO}>Seu nome (como assina)</span>
            <input value={config.medico_nome} onChange={(e) => setConfig({ ...config, medico_nome: e.target.value })} placeholder="Dr. ..." className={CAMPO} />
          </label>
          <label>
            <span className={ROTULO}>Nome do contador</span>
            <input value={config.contador_nome} onChange={(e) => setConfig({ ...config, contador_nome: e.target.value })} className={CAMPO} />
          </label>
          <label>
            <span className={ROTULO}>E-mail do contador</span>
            <input type="email" value={config.contador_email} onChange={(e) => setConfig({ ...config, contador_email: e.target.value })} className={CAMPO} />
          </label>
          <p className="mt-2 text-sm font-medium">Dados para a planilha de pendências</p>
          <p className="-mt-2 text-xs text-muted-foreground">Saem no cabeçalho da planilha que o hospital exige para cobrar cirurgia não paga.</p>
          <label>
            <span className={ROTULO}>Seu nome completo</span>
            <input value={config.medico_nome} onChange={(e) => setConfig({ ...config, medico_nome: e.target.value })} className={CAMPO} />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label>
              <span className={ROTULO}>Empresa (razão social)</span>
              <input value={config.empresa_nome} onChange={(e) => setConfig({ ...config, empresa_nome: e.target.value })} className={CAMPO} />
            </label>
            <CampoCnpj rotulo="CNPJ da empresa (opcional)" valor={config.empresa_cnpj}
              alterar={(empresa_cnpj) => setConfig({ ...config, empresa_cnpj })} />
            <label>
              <span className={ROTULO}>CRM</span>
              <input value={config.crm} onChange={(e) => setConfig({ ...config, crm: e.target.value })} className={CAMPO} />
            </label>
            <label>
              <span className={ROTULO}>Especialidade</span>
              <input value={config.especialidade} onChange={(e) => setConfig({ ...config, especialidade: e.target.value })} className={CAMPO} />
            </label>
            <label className="sm:col-span-2">
              <span className={ROTULO}>Telefone de contato</span>
              <input value={config.contato} onChange={(e) => setConfig({ ...config, contato: e.target.value })} inputMode="tel" className={CAMPO} />
            </label>
          </div>
          <div>
            <Botao ocupado={salvando} desabilitado={cnpjInvalido && config.empresa_cnpj !== estado.config.empresa_cnpj} onClick={salvarConfig}>
              Salvar
            </Botao>
          </div>
        </div>
      </section>
    </div>
  );
}

function LinhaDoHospital({ h, estado, enviar, homonimo }: { h: Hospital; estado: EstadoMedico; enviar: PropsDaAba['enviar']; homonimo: boolean }) {
  const { campos, automacoes } = resumoDoHospital(estado, h);
  const campoId = (campo: string) => `hospital-${h.id}-${campo}`;
  function abrirCampo(campo: string) {
    const destino = document.getElementById(campoId(campo));
    const painel = destino?.closest('details');
    if (painel) painel.open = true;
    destino?.querySelector<HTMLElement>('input, select')?.focus();
  }
  const [contatos, setContatos] = useState({
    nome: h.nome,
    cnpj: h.cnpj ?? '', razao_social: h.razao_social ?? '',
    emails_demonstrativos: h.emails_demonstrativos?.join(', ') ?? '',
    email_notas: h.email_notas ?? '', email_cobrancas: h.email_cobrancas ?? '',
    email_financeiro: h.email_financeiro ?? '', pedido_nota_automatico: h.pedido_nota_automatico ?? false,
    lembrete_contador_auto: h.lembrete_contador_auto ?? false,
  });
  const [regras, setRegras] = useState({
    encaminhar_nota_auto: h.encaminhar_nota_auto ?? false, cobrar_auto: h.cobrar_auto ?? false,
    prazo_demonstrativo_fonte: h.prazo_demonstrativo_fonte ?? '',
    cobrar_tolerancia: h.cobrar_tolerancia ?? 1, cobrar_intervalo: h.cobrar_intervalo ?? 7,
    cobrar_limite: h.cobrar_limite ?? 3, cobrar_modelo: h.cobrar_modelo ?? '',
    contador_prazo: h.contador_prazo ?? 3, contador_intervalo: h.contador_intervalo ?? 7,
    contador_limite: h.contador_limite ?? 2,
  });
  const [email, setEmail] = useState(h.email);
  const [prazo, setPrazo] = useState(String(h.prazo_pagamento_dias));
  const [meses, setMeses] = useState(String(h.demonstrativo_meses ?? 2));
  const [dia, setDia] = useState(String(h.demonstrativo_dia ?? 10));
  const [regua, setRegua] = useState(reguaTexto(reguaDo(h)));
  const cnpjInvalido = cnpjPreenchidoInvalido(contatos.cnpj);
  const cnpjInvalidoAlterado = cnpjInvalido && contatos.cnpj !== (h.cnpj ?? '');
  const mudou = email !== h.email || prazo !== String(h.prazo_pagamento_dias) || meses !== String(h.demonstrativo_meses ?? 2) || dia !== String(h.demonstrativo_dia ?? 10) || regua !== reguaTexto(reguaDo(h));
  const entre = (v: string, min: number, max: number, padrao: number) => Math.min(max, Math.max(min, Number(v) || padrao));

  return (
    <li className="grid items-end gap-2 rounded-xl border border-border p-3 sm:grid-cols-6">
      <div className="sm:col-span-2">
        <span className={ROTULO}>Hospital</span>
        <div className="flex h-10 items-center text-sm font-medium">{h.nome}</div>
        {cnpjPreenchidoInvalido(h.cnpj ?? '') && <p className="text-xs text-amber-800">Pendência fiscal: regularize o CNPJ em Identificação.</p>}
      </div>
      <label id={campoId('email')} className="sm:col-span-2">
        <span className={ROTULO}>E-mail</span>
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={CAMPO} />
      </label>
      <label id={campoId('prazo-pagamento')}>
        <span className={ROTULO}>Paga em (dias)</span>
        <input value={prazo} onChange={(e) => setPrazo(e.target.value)} inputMode="numeric" className={CAMPO} />
      </label>
      <div className="flex items-center justify-end gap-1">
        {mudou && (
          <Botao tipo="secundario" onClick={() => void enviar('PATCH', `/hospitais/${h.id}`, { email, prazo_pagamento_dias: Math.min(365, Math.max(0, Number(prazo) || 0)), demonstrativo_meses: entre(meses, 1, 6, 2), demonstrativo_dia: entre(dia, 1, 28, 10), regua: lerRegua(regua) }, 'Hospital atualizado.')}>
            Salvar
          </Botao>
        )}
        <button
          type="button"
          aria-label={`Apagar ${h.nome}`}
          title="Apagar"
          onClick={() => {
            if (window.confirm(`Apagar ${h.nome}? As cirurgias e os demonstrativos desse hospital são apagados junto.`)) void enviar('DELETE', `/hospitais/${h.id}`, undefined, 'Hospital apagado.');
          }}
          className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-red-600"
        >
          <Trash2 className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <details className="group/checklist min-w-0 rounded-xl border border-border bg-muted/30 text-sm sm:col-span-6">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 py-2.5 font-semibold [&::-webkit-details-marker]:hidden">
          <ClipboardList className="h-4 w-4 shrink-0 text-medico" aria-hidden="true" />
          <span>Checklist de configuração e automações</span>
          <ChevronDown className="ml-auto h-4 w-4 shrink-0 text-muted-foreground group-open/checklist:rotate-180" aria-hidden="true" />
        </summary>
        <div className="space-y-4 border-t border-border px-3 pb-4 pt-3">
        <dl className="divide-y divide-border rounded-lg border border-border bg-background px-2.5">
          {campos.map(([nome, status, campo]) => (
            <div key={campo} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5">
              <dt className="min-w-0 font-medium">{campo === 'vencimento'
                ? <a href="?aba=demonstrativos" className="inline-block py-1 text-medico underline underline-offset-2">{nome}</a>
                : <button onClick={() => abrirCampo(campo)} type="button" className="py-1 text-left text-medico underline underline-offset-2">{nome}</button>}</dt>
              <dd><SeloDoChecklist status={status} /></dd>
            </div>
          ))}
        </dl>
        <p className="text-xs leading-relaxed text-muted-foreground">Status dos dados salvos. Uma fonte registrada indica onde conferir a informação.</p>
        <h3 className="text-sm font-semibold">Situação das automações</h3>
        <ul className="space-y-2">
          {automacoes.map(({ nome, motivos, orientacao }) => (
            <li key={nome} className="rounded-lg border border-border bg-background px-3 py-2.5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                <strong className="font-medium">{nome}</strong>
                <span className={motivos.length ? 'text-xs text-amber-800 dark:text-amber-200' : 'text-xs text-muted-foreground'}>
                  {motivos.length ? 'Bloqueada' : 'Configuração pronta'}
                </span>
              </div>
              {motivos.length > 0
                ? <ul className="mt-1 list-disc pl-4 text-xs text-muted-foreground">{motivos.map((motivo) => <li key={motivo}>{motivo}</li>)}</ul>
                : <p className="mt-1 text-xs text-muted-foreground">{orientacao}</p>}
            </li>
          ))}
        </ul>
        </div>
      </details>
      <div id={campoId('prazo-demonstrativo')} className="flex flex-wrap items-center gap-2 text-sm text-neutral-600 sm:col-span-6">
        <span className="flex items-center gap-1">
          Demonstrativo chega até o dia{' '}
          <Info>O hospital paga por mês. Informe até quando costuma chegar o demonstrativo das cirurgias de um mês. Exemplo: cirurgias de novembro, demonstrativo até o dia 10 de janeiro = dia 10 do 2º mês seguinte. Passou dessa data sem a cirurgia aparecer, ela vira pendência.</Info>
        </span>
        <input value={dia} onChange={(e) => setDia(e.target.value)} inputMode="numeric" aria-label="Dia em que o demonstrativo chega" className={`${CAMPO} !w-16 text-center`} />
        <span>do</span>
        <select value={meses} onChange={(e) => setMeses(e.target.value)} aria-label="Mês em que o demonstrativo chega" className={`${CAMPO} !w-auto`}>
          <option value="1">mês seguinte</option>
          <option value="2">2º mês seguinte</option>
          <option value="3">3º mês seguinte</option>
        </select>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm text-neutral-600 sm:col-span-6">
        <span className="flex items-center gap-1">
          Régua de cobrança (dias){' '}
          <Info>Quando a planilha de pendências sai de novo. O primeiro número conta do vencimento (0 = cobra no dia); os seguintes contam da cobrança anterior. Acabou a lista, repete o último. Padrão 0, 15, 30: cobra no vencimento, de novo em 15 dias, e daí a cada 30.</Info>
        </span>
        <input value={regua} onChange={(e) => setRegua(e.target.value)} onBlur={() => setRegua(reguaTexto(lerRegua(regua)))} aria-label="Régua de cobrança" placeholder="0, 15, 30" className={`${CAMPO} !w-40`} />
      </div>
      <details className="sm:col-span-6 text-sm">
        <summary>Regras de automação</summary>
        <div className="my-2 grid gap-2 sm:grid-cols-2">
          <label id={campoId('encaminhar_nota_auto')}><input type="checkbox" checked={regras.encaminhar_nota_auto} onChange={(e) => setRegras({ ...regras, encaminhar_nota_auto: e.target.checked })} /> Autorizar encaminhamento automático de XML validado para o e-mail de notas</label>
          <label id={campoId('cobrar_auto')}><input type="checkbox" checked={regras.cobrar_auto} onChange={(e) => setRegras({ ...regras, cobrar_auto: e.target.checked })} /> Autorizar solicitações de demonstrativos, questionamentos de divergências e cobranças por e-mail ao hospital</label>
          <label id={campoId('prazo_demonstrativo_fonte')}><span className={ROTULO}>Fonte do prazo de demonstrativos</span>
            <input className={CAMPO} maxLength={240} value={regras.prazo_demonstrativo_fonte}
              placeholder="Contrato, protocolo ou confirmação do hospital"
              onChange={(e) => setRegras({ ...regras, prazo_demonstrativo_fonte: e.target.value })} />
          </label>
          <p className="text-xs text-neutral-500">Confira também o mês e o dia de apresentação deste hospital. Sem fonte registrada, o prazo serve apenas para acompanhamento.</p>
          {([
            ['cobrar_tolerancia', 'Dias após o vencimento', 1, 60], ['cobrar_intervalo', 'Intervalo de cobrança (dias)', 1, 90],
            ['cobrar_limite', 'Limite de cobranças', 1, 10], ['contador_prazo', 'Prazo para emissão da nota (dias)', 1, 60],
            ['contador_intervalo', 'Intervalo entre lembretes ao contador (dias)', 1, 90], ['contador_limite', 'Limite de lembretes ao contador', 0, 10],
          ] as const).map(([chave, titulo, min, max]) => (
            <label key={chave}><span className={ROTULO}>{titulo}</span>
              <input className={CAMPO} type="number" min={min} max={max} value={regras[chave]}
                onChange={(e) => setRegras({ ...regras, [chave]: Number(e.target.value) })} />
            </label>
          ))}
          <label className="sm:col-span-2"><span className={ROTULO}>Mensagem adicional de cobrança</span>
            <textarea rows={3} className="w-full rounded-xl border p-2" maxLength={2000} value={regras.cobrar_modelo}
              onChange={(e) => setRegras({ ...regras, cobrar_modelo: e.target.value })} />
          </label>
          <div><Botao tipo="secundario" onClick={() => void enviar('PATCH', `/hospitais/${h.id}`, regras, 'Regras atualizadas.')}>Salvar regras</Botao></div>
        </div>
      </details>
      <details className="sm:col-span-6 text-sm">
        <summary>Identificação, e-mails e faturamento</summary>
        {homonimo && <p className="my-2 text-amber-800">Existe outro cadastro com nome equivalente. Confira a identidade antes de ajustar o nome ou o CNPJ. Os vínculos deste cadastro são preservados.</p>}
        <p className="my-2 text-muted-foreground">Os envios hospitalares automáticos usam o endereço específico de cobranças ou do financeiro.</p>
        <div className="grid gap-2 sm:grid-cols-2">
          {([
            ['nome', 'Nome do hospital'], ['cnpj', 'CNPJ'], ['razao_social', 'Razão social'], ['emails_demonstrativos', 'Remetentes de demonstrativos (separados por vírgula)'],
            ['email_notas', 'E-mail para notas'], ['email_cobrancas', 'E-mail para cobranças'], ['email_financeiro', 'E-mail do financeiro'],
          ] as const).map(([chave, titulo]) => chave === 'cnpj' ? (
            <div key={chave} id={campoId(chave)}><CampoCnpj rotulo="CNPJ do hospital (opcional)" valor={contatos.cnpj}
              alterar={(cnpj) => setContatos({ ...contatos, cnpj })} /></div>
          ) : (
            <label key={chave} id={campoId(chave)}><span className={ROTULO}>{titulo}</span>
              <input className={CAMPO} value={contatos[chave]} onChange={(e) => setContatos({ ...contatos, [chave]: e.target.value })} />
            </label>
          ))}
          <label id={campoId('pedido_nota_automatico')} className="flex items-center gap-2 sm:col-span-2">
            <input type="checkbox" checked={contatos.pedido_nota_automatico} onChange={(e) => setContatos({ ...contatos, pedido_nota_automatico: e.target.checked })} />
            Autorizar solicitação automática ao contador quando o faturamento automático estiver disponível
          </label>
          <label id={campoId('lembrete_contador_auto')} className="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" checked={contatos.lembrete_contador_auto} onChange={(e) => setContatos({ ...contatos, lembrete_contador_auto: e.target.checked })} />
            Autorizar lembretes automáticos ao contador sobre notas já solicitadas
          </label>
          <div><Botao tipo="secundario" desabilitado={cnpjInvalidoAlterado} onClick={() => void enviar('PATCH', `/hospitais/${h.id}`, {
            ...contatos, cnpj: cnpjInvalido ? undefined : contatos.cnpj, emails_demonstrativos: contatos.emails_demonstrativos.split(/[,;\s]+/).filter(Boolean),
          }, 'Cadastro atualizado.')}>Salvar identificação e contatos</Botao></div>
        </div>
      </details>
    </li>
  );
}
