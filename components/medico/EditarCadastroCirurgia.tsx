'use client';

import { useState } from 'react';
import { competenciaBr, competenciaCanonica } from '@/lib/medico/competencia';
import type { Cirurgia, HistoricoCirurgia } from '@/lib/medico/types';
import { Botao, brl, CAMPO, chamar, Janela, lerNumero, ROTULO, type PropsDaAba } from './ui';

const CAMPOS = {
  paciente: 'Nome do paciente', hospital_id: 'Hospital', data: 'Data da cirurgia', competencia: 'Competência',
  procedimento: 'Procedimento', convenio: 'Convênio e plano', funcao: 'Função do médico', valor: 'Honorário previsto',
  registro: 'Número de registro', atendimento: 'Número de atendimento hospitalar', carteirinha: 'Carteirinha',
  senha: 'Senha de autorização', tuss: 'Código TUSS', observacao: 'Observações', hora: 'Hora',
} as const;
type Campo = keyof typeof CAMPOS;
const ORIGENS = { edicao: 'Edição', colar: 'Texto informado', upload: 'Importação de planilha' } as const;

export function EditarCadastroCirurgia({ cirurgia, origem, estado, enviar, onFechar }: Pick<PropsDaAba, 'estado' | 'enviar'> & {
  cirurgia: Cirurgia; origem: string; onFechar: () => void;
}) {
  const inicial = Object.fromEntries((Object.keys(CAMPOS) as Campo[]).map((k) => [
    k, k === 'valor' ? cirurgia.valor?.toFixed(2).replace('.', ',') ?? '' : cirurgia[k] ?? '',
  ])) as Record<Campo, string>;
  inicial.competencia = cirurgia.competencia ? competenciaBr(cirurgia.competencia) : '';
  const [dados, setDados] = useState(inicial);
  const [ocupado, setOcupado] = useState(false);
  const [historico, setHistorico] = useState<HistoricoCirurgia[] | null>(null);
  const [erro, setErro] = useState('');
  const [buscando, setBuscando] = useState(false);
  const protegido = !!cirurgia.demonstrativo_id || !!cirurgia.cobrada_em || estado.demonstrativos.some((d) => d.itens.some((i) => i.cirurgia_id === cirurgia.id));
  const alterar = (k: Campo, v: string) => setDados((atual) => ({ ...atual, [k]: v }));
  const mostraValor = (k: string, v: string | number | null) => k === 'valor' && typeof v === 'number' ? brl(v)
    : k === 'hospital_id' ? estado.hospitais.find((h) => h.id === v)?.nome ?? String(v ?? '—')
    : k === 'competencia' ? competenciaBr(typeof v === 'string' ? v : null) : String(v ?? '') || '—';

  async function salvar() {
    const patch: Record<string, unknown> = Object.fromEntries(Object.entries(dados).filter(([k, v]) => v !== inicial[k as Campo]));
    if ('competencia' in patch) {
      const competencia = competenciaCanonica(dados.competencia);
      if (dados.competencia.trim() && !competencia) { setErro('Informe a competência no formato MM/AAAA.'); return; }
      patch.competencia = competencia ?? '';
    }
    if ('valor' in patch) {
      const valor = lerNumero(dados.valor);
      if (dados.valor.trim() && (valor === null || valor < 0)) { setErro('Informe um honorário previsto válido.'); return; }
      patch.valor = valor;
    }
    if (!Object.keys(patch).length) { onFechar(); return; }
    setErro('');
    setOcupado(true);
    try {
      const ok = await enviar('PATCH', `/cirurgias/${cirurgia.id}`,
        { ...patch, acao: 'editar_cadastro', revisao_cadastro: cirurgia.revisao_cadastro ?? 0 }, 'Alterações salvas.');
      if (ok) onFechar();
    } finally { setOcupado(false); }
  }

  async function abrirHistorico() {
    if (historico) { setHistorico(null); return; }
    setBuscando(true);
    const resposta = await chamar<{ historico: HistoricoCirurgia[] }>('GET', `/cirurgias/${cirurgia.id}`);
    if (resposta.ok) setHistorico(resposta.dados.historico);
    else setErro(resposta.mensagem);
    setBuscando(false);
  }

  return <Janela titulo="Editar cirurgia" onFechar={onFechar} larga>
    <p className="text-sm text-muted-foreground">Origem: {origem}</p>
    {protegido && <p className="mt-2 rounded-lg bg-amber-50 p-2 text-sm text-amber-900">Esta cirurgia tem vínculos. Alterações na identificação exigem conferência para preservar documentos, notas e pagamentos.</p>}
    <div className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
      {(Object.keys(CAMPOS) as Campo[]).map((k) => {
        const disabled = protegido && ['paciente','hospital_id','data','competencia','procedimento'].includes(k);
        return <label key={k}>
          <span className={ROTULO}>{CAMPOS[k]}</span>
          {k === 'hospital_id' ? <select className={CAMPO} disabled={disabled} value={dados[k]} onChange={(e) => alterar(k,e.target.value)}>
            {estado.hospitais.map((h) => <option key={h.id} value={h.id}>{h.nome}</option>)}
          </select> : k === 'observacao' ? <textarea className={CAMPO} value={dados[k]} onChange={(e) => alterar(k,e.target.value)} />
            : <input className={CAMPO} disabled={disabled} value={dados[k]}
              type={k === 'data' ? 'date' : k === 'hora' ? 'time' : 'text'} inputMode={k === 'valor' ? 'decimal' : undefined}
              onChange={(e) => alterar(k,e.target.value)} />}
        </label>;
      })}
    </div>
    {erro && <p role="alert" className="mt-2 text-sm text-red-700">{erro}</p>}
    <div className="mt-4 flex flex-wrap justify-between gap-2">
      <Botao tipo="secundario" ocupado={buscando} onClick={() => void abrirHistorico()}>{historico ? 'Ocultar histórico' : 'Ver histórico'}</Botao>
      <div className="flex gap-2">
        <Botao tipo="secundario" desabilitado={ocupado} onClick={onFechar}>Cancelar</Botao>
        <Botao ocupado={ocupado} desabilitado={!dados.paciente.trim() || !dados.data || !dados.hospital_id} onClick={() => void salvar()}>Salvar alterações</Botao>
      </div>
    </div>
    {historico && <div className="mt-4 text-sm"><h3 className="font-semibold">Histórico de alterações</h3>
      {!historico.length ? <p>Nenhuma alteração registrada.</p> : <ol className="mt-2 space-y-2">
        {[...historico].reverse().map((item, i) => <li key={`${item.em}:${i}`} className="rounded-xl border border-border p-3">
          <p>{new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }).format(new Date(item.em))} · {ORIGENS[item.origem]}</p>
          <p className="text-xs text-muted-foreground">{item.impacto}</p>
          {Object.entries(item.depois).map(([k, v]) => <p key={k} className="text-xs">{CAMPOS[k as Campo] ?? k}: {mostraValor(k,item.antes[k] ?? null)} → {mostraValor(k,v)}</p>)}
        </li>)}
      </ol>}
    </div>}
  </Janela>;
}
