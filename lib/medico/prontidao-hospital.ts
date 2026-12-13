import { isValidCnpj } from '@/lib/validators/cnpj';
import { empresaMedicaCompleta, hospitalFiscalmenteCompleto } from './identificacao-fiscal';
import type { EstadoMedico, Hospital } from './types';

const emailValido = (email?: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email?.trim() ?? '');
const texto = (valor?: string) => !!valor?.trim();

type EstadoDeProntidao = Pick<EstadoMedico, 'integracoes' | 'automacao' | 'config' | 'hospitais' | 'demonstrativos'>;

export function situacaoValidacaoFiscal(estado: EstadoDeProntidao): string {
  const { integracoes, automacao } = estado;
  if (!integracoes.validacao_fiscal) return 'Desativada para esta conta';
  if (!integracoes.prontidao?.verificador) return 'Falta configurar o verificador oficial';
  if (!integracoes.prontidao.contador || !integracoes.email_entrada ||
    ['nao_configurado', 'configuracao_pendente'].includes(integracoes.email_estado ?? 'nao_configurado')) {
    return 'Falta configurar o recebimento de notas do contador';
  }
  if (automacao?.status === 'erro') return 'Última verificação do agendador falhou. Consulte Automações';
  if (!automacao?.agendador_disponivel || !['ativa', 'executando'].includes(automacao.status)) {
    return 'Agendamento indisponível ou pausado';
  }
  if (!emailValido(estado.config.contador_email) || !empresaMedicaCompleta(estado.config) ||
    !estado.hospitais.some((h) => !h.exemplo && hospitalFiscalmenteCompleto(h))) {
    return 'Falta completar a identificação fiscal e o cadastro do contador';
  }
  return estado.demonstrativos.some((d) => !d.exemplo && d.fiscal_validada)
    ? 'Há validação independente no histórico. A conexão é verificada a cada nota elegível'
    : 'Configurada, aguardando a primeira validação independente confirmada';
}

export function resumoDoHospital(estado: EstadoDeProntidao, h: Hospital) {
  const notas = estado.demonstrativos.filter((d) => d.hospital_id === h.id && !d.exemplo && d.tipo === 'hospital');
  const notasRegistradas = notas.filter((d) => d.nota_emitida_em);
  const condicoes = notasRegistradas.filter((d) => d.conferencia_hospitalar?.pagamento?.vencimento &&
    d.conferencia_hospitalar.pagamento.vencimento === d.vencimento_em);
  const fonte = (h.prazo_demonstrativo_fonte?.trim().length ?? 0) >= 3;
  const prazo = Number.isInteger(h.demonstrativo_dia) && h.demonstrativo_dia! >= 1 && h.demonstrativo_dia! <= 28 &&
    Number.isInteger(h.demonstrativo_meses) && h.demonstrativo_meses! >= 1 && h.demonstrativo_meses! <= 6;
  const remetentes = [h.email, ...(h.emails_demonstrativos ?? [])].filter(emailValido);
  const financeiro = emailValido(h.email_cobrancas) || emailValido(h.email_financeiro);
  const estadoCampo = (valor: string | undefined, valido = true) => !texto(valor) ? 'Ausente' : valido ? 'Preenchido' : 'Inválido';
  const statusFonte = estadoCampo(h.prazo_demonstrativo_fonte, fonte);
  const campos: [string, string, string][] = [
    ['Contato geral', estadoCampo(h.email, emailValido(h.email)), 'email'],
    ['Remetentes autorizados', remetentes.length ? 'Preenchido' : (h.emails_demonstrativos?.length ? 'Inválido' : 'Ausente'), 'emails_demonstrativos'],
    ['Razão social do tomador', estadoCampo(h.razao_social), 'razao_social'],
    ['CNPJ do tomador', estadoCampo(h.cnpj, isValidCnpj(h.cnpj ?? '')), 'cnpj'],
    ['E-mail de notas fiscais', estadoCampo(h.email_notas, emailValido(h.email_notas)), 'email_notas'],
    ['E-mail financeiro', estadoCampo(h.email_financeiro, emailValido(h.email_financeiro)), 'email_financeiro'],
    ['E-mail de cobranças', estadoCampo(h.email_cobrancas, emailValido(h.email_cobrancas)), 'email_cobrancas'],
    ['Prazo de demonstrativos', prazo ? fonte ? 'Preenchido' : 'Sem comprovação' :
      h.demonstrativo_dia != null || h.demonstrativo_meses != null ? 'Inválido' : 'Ausente', 'prazo-demonstrativo'],
    ['Fonte do prazo de demonstrativos', fonte ? 'Fonte registrada' : statusFonte, 'prazo_demonstrativo_fonte'],
    ['Prazo de pagamento', h.prazo_pagamento_dias > 0 ? 'Previsão cadastral · confirme por nota' : 'Ausente', 'prazo-pagamento'],
    ['Marco e vencimento contratual', condicoes.length ? `Confirmado em ${condicoes.length} de ${notasRegistradas.length} notas` : 'Sem comprovação por nota', 'vencimento'],
    ['Solicitações ao contador', h.pedido_nota_automatico ? 'Autorizadas' : 'Sem autorização', 'pedido_nota_automatico'],
    ['Lembretes ao contador', h.lembrete_contador_auto ? 'Autorizados' : 'Sem autorização', 'lembrete_contador_auto'],
    ['Encaminhamento de XML validado', h.encaminhar_nota_auto ? 'Autorizado' : 'Sem autorização', 'encaminhar_nota_auto'],
    ['Solicitações ao hospital e cobranças', h.cobrar_auto ? 'Autorizadas' : 'Sem autorização', 'cobrar_auto'],
  ];
  const { integracoes, automacao } = estado;
  const agenda = automacao?.agendador_disponivel && ['ativa', 'executando'].includes(automacao.status);
  const scheduler = agenda ? '' : 'Ative o agendamento em Automações ou fale com a 2BSUPPLY para liberar a conta.';
  const entrada = integracoes.email_entrada && ['aguardando', 'operacional', 'falha_autenticacao', 'falha_processamento']
    .includes(integracoes.email_estado ?? '') ? '' : 'Configure o recebimento em Integrações.';
  const agendaDocumentos = automacao?.agendador_disponivel ? '' :
    'Peça à 2BSUPPLY para liberar o agendador de documentos para esta conta.';
  const fiscal = hospitalFiscalmenteCompleto(h) && empresaMedicaCompleta(estado.config) ? '' :
    'Complete a razão social e o CNPJ válido do hospital e da empresa médica em Cadastros.';
  const contador = emailValido(estado.config.contador_email) ? '' : 'Cadastre um e-mail válido para o contador.';
  const controleContador = integracoes.prontidao?.contador ? '' : 'Peça à 2BSUPPLY para configurar o recebimento e a data de liberação das notas.';
  const contatoNotas = emailValido(h.email_notas) ? '' : 'Preencha o e-mail de notas fiscais.';
  const exigeVerificador = integracoes.prontidao?.verificador ? '' : 'Peça à 2BSUPPLY para configurar o verificador oficial.';
  const hospitalFinanceiro = [
    h.cobrar_auto ? '' : 'Autorize os e-mails ao hospital em Regras de automação.',
    financeiro ? '' : 'Preencha o e-mail de cobranças ou do financeiro.',
  ];
  const flag = (id: string) => automacao?.financeiro?.some((item) => item.id === id && item.habilitada)
    ? '' : 'Peça à 2BSUPPLY para liberar esta função.';
  const envio = (id: string, checks: string[]) => [
    flag(id), scheduler, entrada, integracoes.email_envio ? '' : 'Configure a saída de e-mail em Integrações.', ...checks,
  ];
  const linhas: [string, string[], string][] = [
    ['Receber e processar demonstrativos', [entrada, agendaDocumentos, integracoes.prontidao?.documentos ? '' :
      'Peça à 2BSUPPLY para liberar o processamento de demonstrativos para esta conta.',
    remetentes.length ? '' : 'Cadastre um remetente autorizado ou o e-mail geral do hospital.'],
    'Aguardando arquivo elegível de remetente autenticado.'],
    ['Solicitar nota ao contador', envio('pedido_nota', [
      h.pedido_nota_automatico ? '' : 'Autorize a solicitação em Identificação e faturamento.', fiscal, contador, controleContador,
    ]), 'Aguardando demonstrativo autorizado e elegível.'],
    ['Lembrar o contador', envio('lembrete_contador', [
      h.lembrete_contador_auto ? '' : 'Autorize os lembretes em Identificação e faturamento.',
      (h.contador_limite ?? 2) > 0 ? '' : 'Defina um limite de lembretes maior que zero.', fiscal, contador, controleContador,
    ]), 'Aguardando nota já solicitada e prazo de lembrete.'],
    ['Validar nota fiscal', [integracoes.validacao_fiscal ? '' : 'Peça à 2BSUPPLY para liberar o recebimento e a validação de notas.',
      entrada, scheduler, exigeVerificador, fiscal, contador, controleContador],
    'A validação será tentada ao receber um XML elegível do contador.'],
    ['Encaminhar XML validado', envio('envio_nota', [
      h.encaminhar_nota_auto ? '' : 'Autorize o encaminhamento de XML em Regras de automação.', fiscal, contatoNotas, exigeVerificador,
    ]), 'Aguardando XML com evidência independente. A situação fiscal será reconsultada antes do envio.'],
    ['Encaminhar após conferência manual', envio('envio_autorizado', [contatoNotas]),
      'Cada nota exige conferência e autorização explícita do destinatário.'],
    ['Solicitar demonstrativo atrasado', envio('cobranca_demonstrativo', [
      ...hospitalFinanceiro, prazo && fonte ? '' : 'Informe o dia, o mês e a fonte de comprovação do prazo.',
    ]), 'Aguardando procedimento realizado e demonstrativo atrasado.'],
    ['Questionar divergências', envio('cobranca_divergencia', [
      ...hospitalFinanceiro, notas.some((d) => d.conferencia_hospitalar?.divergencia) ? '' :
        'Confirme a divergência e sua fonte em Demonstrativos e notas quando houver uma ocorrência.',
    ]), 'O sistema verifica a divergência e o histórico antes de enviar.'],
    ['Cobrar pagamentos', envio('cobranca_pagamento', [
      ...hospitalFinanceiro, condicoes.length ? '' : 'Confirme o marco e o vencimento contratual da nota em Demonstrativos e notas.',
    ]), 'Exige saldo vencido, cobertura bancária atual e ausência de contestação ou pagamento a conferir.'],
  ];
  return { campos, automacoes: linhas.map(([nome, requisitos, orientacao]) => ({
    nome, motivos: h.exemplo ? ['Este cadastro é de exemplo.'] : requisitos.filter(Boolean), orientacao,
  })) };
}
