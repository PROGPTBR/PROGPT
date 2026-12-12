import { hojeEmBrasilia } from '@/lib/vitrine/datas';
import { etapaDaCirurgia } from './agenda';
import { passouDoCiclo, pagamentoIntegral, saldoDaNota, ultimaDataDePagamento, valorRecebido } from './conciliacao';
import { normalizarDocumento } from './documento-leitura';
import type { Cirurgia, Demonstrativo, EstadoMedico, EventoFinanceiro } from './types';

export type StatusMedico = { rotulo: string; cor: 'verde' | 'azul' | 'amarelo' | 'vermelho' | 'laranja' | 'neutro'; detalhes?: string[] };

function somarDias(data: string, dias: number) {
  const d = new Date(`${data}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}
const formatar = (data: string) => data.split('-').reverse().join('/');

export function statusMedico(estado: EstadoMedico, hoje: string, c?: Cirurgia, demonstrativo?: Demonstrativo): StatusMedico {
  const d = demonstrativo ?? estado.demonstrativos.find((item) => item.id === c?.demonstrativo_id);
  const h = estado.hospitais.find((hospital) => hospital.id === (c?.hospital_id ?? d?.hospital_id));
  const eventos = (estado.automacao.eventos_financeiros ?? []).filter((e) =>
    e.acao === 'cobranca_demonstrativo' ? !!c && !!e.cirurgias_cobranca?.includes(c.id) : !!d && e.demonstrativo_id === d.id);
  const ultimo = (acao: string) => eventos.find((e) => e.acao === acao);
  const aceito = (acao: string) => eventos.find((e) => e.acao === acao && e.status === 'enviado' && !!e.enviado_em);
  const falha = (acao: string) => {
    const e = ultimo(acao);
    return e?.status === 'falhou' ? ['O último envio falhou. Confira Automações.']
      : e?.status === 'revisao' ? ['Resultado do último envio incerto. Confira Automações.'] : [];
  };
  const envio = (e: EventoFinanceiro | undefined, intervalo?: number, limite = 0, ativo = false) => {
    if (!e?.enviado_em) return [];
    const dia = hojeEmBrasilia(new Date(e.enviado_em));
    const detalhes = [`Rodada ${e.rodada} aceita pelo SMTP em ${formatar(dia)}. Entrega não confirmada.`];
    const podeRepetir = ativo && intervalo !== undefined && e === ultimo(e.acao) && e.rodada < limite
      && (!e.suspensa_em || !!e.retomada_em) && estado.automacao.status === 'ativa'
      && estado.automacao.financeiro?.some((f) => f.id === e.acao && f.operacional);
    if (podeRepetir) detalhes.push(`Próxima ação elegível a partir de ${formatar(somarDias(dia, intervalo))}.`);
    return detalhes;
  };
  const etapa = c ? etapaDaCirurgia(c, hoje) : 'realizada';
  if (etapa === 'cancelada') return { rotulo: 'Cancelada', cor: 'neutro' };
  if (etapa === 'agendada') return { rotulo: 'Aguardando cirurgia', cor: 'azul' };
  if (etapa === 'a_confirmar') return { rotulo: 'Aguardando confirmação', cor: 'amarelo' };

  if (d) {
    const pagamento = ultimaDataDePagamento(d);
    if (pagamentoIntegral(d)) return { rotulo: 'Pagamento recebido', cor: 'verde', detalhes: pagamento ? [`Registrado em ${formatar(pagamento)}.`] : [] };
    if (valorRecebido(d) > 0 && saldoDaNota(d) > 0) return { rotulo: 'Pagamento parcial', cor: 'amarelo' };
    if (d.conferencia_documental || (d.pago_em && d.valor_pago === null)) return { rotulo: 'Em conferência', cor: 'amarelo' };
    const divergente = d.itens.some((item) => {
      const cirurgia = c ? (item.cirurgia_id === c.id ? c : undefined) : estado.cirurgias.find((i) => i.id === item.cirurgia_id);
      return cirurgia?.valor != null && item.valor != null && Math.abs(cirurgia.valor - item.valor) > 0.005;
    });
    if (divergente) {
      const e = aceito('cobranca_divergencia');
      return { rotulo: e ? 'Divergência questionada' : 'Divergência em conferência', cor: 'amarelo', detalhes: [...envio(e), ...falha('cobranca_divergencia')] };
    }
    if (d.contestacao_aberta) return { rotulo: 'Em conferência', cor: 'amarelo' };
    if (d.nota_enviada_em) {
      const vence = d.vencimento_em || somarDias(d.nota_enviada_em, d.tipo === 'direto' ? 3 : h?.prazo_pagamento_dias ?? 30);
      const e = aceito('cobranca_pagamento');
      if (hoje > vence && d.tipo === 'hospital' && !e && d.conferencia_hospitalar?.pagamento?.vencimento !== vence) {
        return { rotulo: 'Conferência necessária', cor: 'amarelo',
          detalhes: ['Confirme o vencimento contratual e os créditos recebidos antes de cobrar o hospital.'] };
      }
      if (hoje > vence) return { rotulo: e ? 'Hospital cobrado' : 'Pagamento vencido', cor: 'vermelho',
        detalhes: [`Vencimento em ${formatar(vence)}.`, ...(!e && d.tipo === 'hospital' ? ['A cobrança depende da conferência atualizada do extrato na aba Banco.'] : []), ...envio(e), ...falha('cobranca_pagamento')] };
      return { rotulo: 'Aguardando pagamento', cor: 'azul', detalhes: [
        `Nota enviada ${d.tipo === 'direto' ? 'ao paciente' : 'ao hospital'} em ${formatar(d.nota_enviada_em)}.`, `Vencimento em ${formatar(vence)}.`] };
    }
    if (d.nota_emitida_em) {
      const envioFiscal = ultimo('envio_nota');
      const detalhes = [`Emissão registrada em ${formatar(d.nota_emitida_em)}.`, ...falha('envio_nota')];
      if (envioFiscal?.status === 'falhou' || envioFiscal?.status === 'revisao') {
        return { rotulo: 'Falha no encaminhamento', cor: 'vermelho', detalhes };
      }
      if (envioFiscal?.status === 'pendente' || envioFiscal?.status === 'processando') {
        return { rotulo: 'Aguardando encaminhamento', cor: 'azul', detalhes };
      }
      return { rotulo: d.fiscal_validada ? 'Nota fiscal validada' : 'Nota fiscal emitida', cor: 'azul', detalhes };
    }
    if (d.nota_pedida_em) {
      const recebida = estado.entradas.find((entrada) => !entrada.tratado_em && entrada.leitura?.tipo === 'nota'
        && entrada.leitura.demonstrativoSugerido === d.id);
      if (recebida) {
        const fiscal = recebida.leitura?.fiscal;
        const rotulo = fiscal === 'inconsistente' ? 'Nota fiscal inconsistente' : fiscal === 'conferencia'
          ? 'Conferência necessária' : 'Nota recebida, aguardando validação';
        return { rotulo, cor: 'amarelo', detalhes: recebida.leitura?.motivo ? [recebida.leitura.motivo] : [] };
      }
      const pedido = aceito('pedido_nota');
      const e = aceito('lembrete_contador');
      const aceitoEm = pedido?.enviado_em ? hojeEmBrasilia(new Date(pedido.enviado_em)) : null;
      const prazo = aceitoEm ? somarDias(aceitoEm, h?.contador_prazo ?? 3) : null;
      const atrasada = !!prazo && hoje >= prazo;
      return { rotulo: e ? 'Lembrete enviado ao contador' : atrasada ? 'Prazo de emissão vencido' : 'Aguardando nota fiscal',
        cor: atrasada ? 'amarelo' : 'azul',
        detalhes: [`Solicitação registrada em ${formatar(d.nota_pedida_em)}.`,
          ...(prazo ? [`Prazo de emissão em ${formatar(prazo)}.`] : []),
          ...envio(e ?? aceito('pedido_nota'), e ? h?.contador_intervalo ?? 7 : undefined, h?.contador_limite ?? 2, !!h?.lembrete_contador_auto),
          ...falha('lembrete_contador')] };
    }
    const pedido = ultimo('pedido_nota');
    return { rotulo: pedido?.status === 'pendente' || pedido?.status === 'processando' ? 'Solicitação de nota preparada'
      : c ? 'Procedimento autorizado' : 'Aguardando autorização para faturamento', cor: 'azul', detalhes: falha('pedido_nota') };
  }
  if (c) {
    const entrada = estado.entradas.find((e) => e.canal === 'email' && !e.tratado_em && !e.leitura?.duplicado
      && ['autorizacao', 'complementar'].includes(e.leitura?.tipo ?? '') && e.leitura?.linhas.some((l) =>
        !!h && normalizarDocumento(h.nome) === normalizarDocumento(l.hospital)
        && estado.hospitais.filter((item) => normalizarDocumento(item.nome) === normalizarDocumento(l.hospital)).length === 1
        && l.data === c.data && normalizarDocumento(l.paciente) === normalizarDocumento(c.paciente)
        && normalizarDocumento(l.procedimento) === normalizarDocumento(c.procedimento)
        && (!l.registro || !c.registro || l.registro.trim().toLowerCase() === c.registro.trim().toLowerCase())));
    if (entrada) return { rotulo: entrada.processar_em ? 'Demonstrativo recebido' : 'Em conferência', cor: 'amarelo' };
    const e = aceito('cobranca_demonstrativo');
    const atraso = passouDoCiclo(c, estado.demonstrativos, hoje, estado.hospitais);
    if (e) return { rotulo: 'Demonstrativo solicitado', cor: 'azul',
      detalhes: [...envio(e, h?.cobrar_intervalo ?? 7, h?.cobrar_limite ?? 3, !!h?.cobrar_auto && atraso), ...falha(e.acao)] };
    if (c.cobrada_em) return { rotulo: 'Demonstrativo solicitado', cor: 'azul', detalhes: [`Cobrança registrada em ${formatar(c.cobrada_em)}.`, ...falha('cobranca_demonstrativo')] };
    if (atraso) return (h?.prazo_demonstrativo_fonte?.trim().length ?? 0) >= 3
      ? { rotulo: 'Demonstrativo atrasado', cor: 'vermelho', detalhes: falha('cobranca_demonstrativo') }
      : { rotulo: 'Prazo de demonstrativo a conferir', cor: 'amarelo',
        detalhes: ['Registre a fonte do prazo no cadastro do hospital antes da solicitação automática.', ...falha('cobranca_demonstrativo')] };
  }
  return { rotulo: 'Aguardando demonstrativo', cor: 'laranja' };
}
