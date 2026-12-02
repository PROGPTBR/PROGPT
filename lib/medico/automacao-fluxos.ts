import { avisos, pendencias } from './conciliacao';
import type { AutomationActivity, AutomationFlow, EstadoMedico } from './types';

type EstadoBase = Omit<EstadoMedico, 'automacao'>;

export function fluxosDaAutomacao(estado: EstadoBase): AutomationFlow[] {
  const temHospital = estado.hospitais.some((h) => !h.exemplo);
  const emailLigado = !!estado.integracoes.email_entrada;
  const canalDeAviso =
    (estado.config.avisos_email && !!estado.config.medico_email.trim() && estado.integracoes.email_envio) ||
    (estado.config.avisos_whatsapp && !!estado.config.whatsapp_numero.trim() && estado.integracoes.whatsapp);

  return [
    {
      id: 'emails_hospitais',
      nome: 'E-mails dos hospitais',
      descricao: 'Recebe e separa e-mails encaminhados pelos hospitais.',
      operacional: emailLigado && temHospital,
      dependencia: !temHospital ? 'Cadastre ao menos um hospital.' : !emailLigado ? 'Configure o encaminhamento de e-mail.' : null,
    },
    {
      id: 'anexos_demonstrativos',
      nome: 'Anexos e demonstrativos',
      descricao: 'Extrai o conteúdo dos anexos recebidos para conferência.',
      operacional: emailLigado && temHospital,
      dependencia: !temHospital ? 'Cadastre ao menos um hospital.' : !emailLigado ? 'O e-mail de entrada ainda não está disponível.' : null,
    },
    {
      id: 'pagamentos_pendentes',
      nome: 'Pagamentos pendentes',
      descricao: 'Identifica cirurgias fora do demonstrativo ou do prazo de pagamento.',
      operacional: temHospital,
      dependencia: temHospital ? null : 'Cadastre ao menos um hospital.',
    },
    {
      id: 'divergencias_valores',
      nome: 'Divergências de valores',
      descricao: 'Compara o valor esperado, o valor líquido da nota e o valor recebido.',
      operacional: temHospital,
      dependencia: temHospital ? null : 'Cadastre ao menos um hospital.',
    },
    {
      id: 'notas_pendentes',
      nome: 'Notas fiscais pendentes',
      descricao: 'Aponta demonstrativos que ainda precisam de emissão ou envio da nota.',
      operacional: temHospital && !!estado.config.contador_email.trim(),
      dependencia: !temHospital ? 'Cadastre ao menos um hospital.' : !estado.config.contador_email.trim() ? 'Informe o e-mail do contador.' : null,
    },
    {
      id: 'lembretes_cobranca',
      nome: 'Lembretes de cobranças',
      descricao: 'Inclui pendências vencidas nos avisos enviados ao próprio médico.',
      operacional: temHospital && canalDeAviso,
      dependencia: !temHospital ? 'Cadastre ao menos um hospital.' : !canalDeAviso ? 'Ative um canal de avisos.' : null,
    },
    {
      id: 'lembretes_contador',
      nome: 'Lembretes relacionados ao contador',
      descricao: 'Lembra o médico quando uma nota ainda depende do contador.',
      operacional: !!estado.config.contador_email.trim() && canalDeAviso,
      dependencia: !estado.config.contador_email.trim() ? 'Informe o e-mail do contador.' : !canalDeAviso ? 'Ative um canal de avisos.' : null,
    },
  ];
}

const atividade = (automacao: string, descricao: string, resultado: string, atencao: boolean): AutomationActivity => ({
  id: '',
  execucao_id: '',
  automacao,
  descricao,
  resultado,
  status: atencao ? 'atencao' : 'sucesso',
  created_at: '',
});

export function verificarFluxos(estado: EstadoBase, hoje: string): AutomationActivity[] {
  const fluxos = new Map(fluxosDaAutomacao(estado).map((f) => [f.id, f]));
  const resultado: AutomationActivity[] = [];
  const incluir = (id: string, descricao: string, texto: string, atencao: boolean) => {
    const fluxo = fluxos.get(id)!;
    if (fluxo.operacional) resultado.push(atividade(fluxo.nome, descricao, texto, atencao));
  };

  const emails = estado.entradas.filter((e) => e.canal === 'email').length;
  incluir('emails_hospitais', 'Caixa de entrada verificada.', `${emails} e-mail(is) aguardando conferência.`, emails > 0);
  incluir('anexos_demonstrativos', 'Anexos recebidos foram indexados pelo fluxo de entrada.', `${emails} entrada(s) disponível(is) para processamento.`, emails > 0);

  const pagamentos = pendencias(estado.cirurgias, estado.hospitais, hoje, estado.demonstrativos).filter((p) => p.atrasada).length;
  incluir('pagamentos_pendentes', 'Cirurgias e demonstrativos conferidos.', `${pagamentos} pagamento(s) pendente(s) encontrado(s).`, pagamentos > 0);

  const divergencias = estado.demonstrativos.filter((d) => {
    if (!d.pago_em || d.valor_pago == null) return false;
    const esperado = d.nota_liquido ?? d.valor_total;
    return Math.abs(esperado - d.valor_pago) >= 0.01;
  }).length;
  incluir('divergencias_valores', 'Valores esperados e recebidos comparados.', `${divergencias} divergência(s) encontrada(s).`, divergencias > 0);

  const notas = estado.demonstrativos.filter((d) => d.tipo !== 'direto' && !d.nota_enviada_em && (!!d.nota_pedida_em || d.itens.length > 0)).length;
  incluir('notas_pendentes', 'Situação das notas fiscais verificada.', `${notas} nota(s) ainda pendente(s).`, notas > 0);

  const alertas = avisos(estado.demonstrativos, estado.cirurgias, estado.hospitais, hoje);
  const cobrancas = alertas.filter((a) => a.tipo === 'pendencia').length;
  incluir('lembretes_cobranca', 'Pendências vencidas incluídas no resumo do médico.', `${cobrancas} lembrete(s) de cobrança preparado(s).`, cobrancas > 0);
  const contador = alertas.filter((a) => a.tipo !== 'pendencia').length;
  incluir('lembretes_contador', 'Pendências de nota incluídas no resumo do médico.', `${contador} lembrete(s) relacionado(s) ao contador preparado(s).`, contador > 0);
  return resultado;
}
