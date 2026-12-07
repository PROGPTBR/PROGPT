import { avisos, etapaDe, pendencias, saldoDaNota, valorRecebido } from './conciliacao';
import type { AutomationActivity, AutomationFlow, DestinoDaAutomacao, EstadoMedico } from './types';

type EstadoBase = Omit<EstadoMedico, 'automacao'>;

// O que a automação da Área Médica verifica e o que falta para cada verificação
// funcionar. PURO. Cada pendência diz ONDE o médico resolve (destino), para a
// tela mostrar um botão em vez de uma mensagem de erro.

function sinais(estado: EstadoBase) {
  const hospitais = estado.hospitais.filter((h) => !h.exemplo);
  const temHospital = hospitais.length > 0;
  const semEmail = hospitais.filter((h) => !h.email.trim()).map((h) => h.nome);
  const servidorRecebe = !!estado.integracoes.email_entrada;
  const emailRecebido = !!estado.integracoes.email_recebido;
  const contador = !!estado.config.contador_email.trim();
  const canalDeAviso =
    (estado.config.avisos_email && !!estado.config.medico_email.trim() && estado.integracoes.email_envio) ||
    (estado.config.avisos_whatsapp && !!estado.config.whatsapp_numero.trim() && estado.integracoes.whatsapp);
  const bancoLigado = !!estado.conta && !estado.conta.erro;
  return { temHospital, semEmail, servidorRecebe, emailRecebido, contador, canalDeAviso: !!canalDeAviso, bancoLigado };
}

const SEM_HOSPITAL = 'Cadastre os hospitais onde você opera.';

export function fluxosDaAutomacao(estado: EstadoBase): AutomationFlow[] {
  const s = sinais(estado);
  const pendenciaDoEmail = (): { texto: string | null; destino: DestinoDaAutomacao | null } => {
    if (!s.temHospital) return { texto: SEM_HOSPITAL, destino: 'cadastros' };
    if (!s.servidorRecebe) return { texto: 'A 2B Supply está ligando o recebimento de e-mails. Não precisa fazer nada agora.', destino: null };
    if (!s.emailRecebido) return { texto: 'Encaminhe os e-mails dos hospitais para o seu endereço de entrada. O passo a passo está em Integrações.', destino: 'integracoes' };
    return { texto: null, destino: null };
  };
  const email = pendenciaDoEmail();
  const contadorPendente = !s.contador ? 'Informe o e-mail do seu contador.' : null;
  const avisoPendente = !s.canalDeAviso ? 'Diga onde quer receber os avisos (seu e-mail ou WhatsApp).' : null;

  return [
    {
      id: 'emails_hospitais',
      nome: 'E-mails dos hospitais',
      descricao: 'Recebe os e-mails que você encaminha dos hospitais e separa os demonstrativos.',
      operacional: s.temHospital && s.servidorRecebe && s.emailRecebido,
      dependencia: email.texto,
      destino: email.destino,
    },
    {
      id: 'anexos_demonstrativos',
      nome: 'Anexos e demonstrativos',
      descricao: 'Lê o PDF ou a planilha que vem anexada no e-mail do hospital.',
      operacional: s.temHospital && s.servidorRecebe && s.emailRecebido,
      dependencia: email.texto,
      destino: email.destino,
    },
    {
      id: 'pagamentos_pendentes',
      nome: 'Pagamentos pendentes',
      descricao: 'Aponta as cirurgias que ficaram fora do demonstrativo ou passaram do prazo.',
      operacional: s.temHospital,
      dependencia: s.temHospital ? null : SEM_HOSPITAL,
      destino: s.temHospital ? null : 'cadastros',
    },
    {
      id: 'divergencias_valores',
      nome: 'Divergências de valores',
      descricao: 'Compara o valor da nota com o que caiu na conta.',
      operacional: s.temHospital,
      dependencia: s.temHospital ? null : SEM_HOSPITAL,
      destino: s.temHospital ? null : 'cadastros',
    },
    {
      id: 'pagamentos_banco',
      nome: 'Pagamentos que caem no banco',
      descricao: 'Aponta créditos do BTG para conferência das notas.',
      operacional: s.bancoLigado,
      dependencia: s.bancoLigado
        ? null
        : estado.conta?.erro
          ? 'A ligação com o BTG precisa ser refeita. Abra a aba Banco e conecte de novo.'
          : !estado.integracoes.btg
            ? 'A ligação direta depende de homologação e validação. Confira o extrato por arquivo na aba Banco.'
            : 'Ligue a sua conta do BTG na aba Banco. Leva 1 minuto.',
      destino: s.bancoLigado ? null : 'banco',
    },
    {
      id: 'notas_pendentes',
      nome: 'Notas fiscais pendentes',
      descricao: 'Aponta os demonstrativos que ainda esperam a nota do contador ou o envio ao hospital.',
      operacional: s.temHospital && s.contador,
      dependencia: !s.temHospital ? SEM_HOSPITAL : contadorPendente,
      destino: !s.temHospital || !s.contador ? 'cadastros' : null,
    },
    {
      id: 'lembretes_cobranca',
      nome: 'Lembretes de cobranças',
      descricao: 'Coloca as pendências vencidas no aviso que você recebe de manhã.',
      operacional: s.temHospital && s.canalDeAviso,
      dependencia: !s.temHospital ? SEM_HOSPITAL : avisoPendente,
      destino: !s.temHospital ? 'cadastros' : !s.canalDeAviso ? 'integracoes' : null,
    },
    {
      id: 'lembretes_contador',
      nome: 'Lembretes relacionados ao contador',
      descricao: 'Lembra você quando uma nota ainda depende do contador.',
      operacional: s.contador && s.canalDeAviso,
      dependencia: contadorPendente ?? avisoPendente,
      destino: !s.contador ? 'cadastros' : !s.canalDeAviso ? 'integracoes' : null,
    },
  ];
}

/** Passo a passo para automatizar tudo, na ordem em que o médico faz. */
export type PassoDaAutomacao = {
  id: 'hospitais' | 'contador' | 'avisos' | 'email' | 'banco';
  titulo: string;
  feito: boolean;
  /** O que falta, em uma frase. Vazio quando está feito. */
  falta: string;
  destino: DestinoDaAutomacao | null;
  /** Quem resolve o que falta: o médico ou a 2B Supply. */
  quem: 'voce' | '2b';
};

export function passosParaAutomatizar(estado: EstadoBase): PassoDaAutomacao[] {
  const s = sinais(estado);
  const hospitaisFeito = s.temHospital && s.semEmail.length === 0;
  return [
    {
      id: 'hospitais',
      titulo: 'Hospitais cadastrados, com o e-mail de cada um',
      feito: hospitaisFeito,
      falta: !s.temHospital ? 'Cadastre os hospitais onde você opera.' : hospitaisFeito ? '' : `Falta o e-mail de: ${s.semEmail.join(', ')}. É para onde vão a nota e a cobrança.`,
      destino: 'cadastros',
      quem: 'voce',
    },
    {
      id: 'contador',
      titulo: 'E-mail do contador',
      feito: s.contador,
      falta: s.contador ? '' : 'O pedido de nota sai para esse e-mail.',
      destino: 'cadastros',
      quem: 'voce',
    },
    {
      id: 'avisos',
      titulo: 'Onde você recebe os avisos',
      feito: s.canalDeAviso,
      falta: s.canalDeAviso ? '' : 'Informe o seu e-mail ou WhatsApp e ligue os avisos.',
      destino: 'integracoes',
      quem: 'voce',
    },
    {
      id: 'email',
      titulo: 'E-mails dos hospitais chegando sozinhos',
      feito: s.servidorRecebe && s.emailRecebido,
      falta: !s.servidorRecebe
        ? 'A 2B Supply está ligando o recebimento. Não precisa fazer nada agora.'
        : s.emailRecebido
          ? ''
          : 'Encaminhe os e-mails dos hospitais para o seu endereço de entrada. São 5 passos no Gmail, feitos uma vez no computador.',
      destino: s.servidorRecebe ? 'integracoes' : null,
      quem: s.servidorRecebe ? 'voce' : '2b',
    },
    {
      id: 'banco',
      titulo: 'Conta do BTG ligada',
      feito: s.bancoLigado,
      falta: s.bancoLigado
        ? ''
        : estado.conta?.erro
          ? 'A ligação precisa ser refeita: conecte de novo.'
          : estado.integracoes.btg
            ? 'Digite o CNPJ, entre com o login do BTG Empresas e autorize a leitura.'
            : 'Homologação e validação pendentes. Você pode conferir extratos por arquivo.',
      destino: 'banco',
      quem: estado.integracoes.btg || estado.conta ? 'voce' : '2b',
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
  incluir('emails_hospitais', 'Caixa de entrada verificada.', emails ? `${emails} e-mail(s) esperando a sua conferência em Demonstrativos.` : 'Nenhum e-mail novo.', emails > 0);
  incluir('anexos_demonstrativos', 'Fila de documentos verificada.', emails ? `${emails} e-mail(s) em processamento ou aguardando conferência.` : 'Nenhum documento pendente.', emails > 0);

  const pagamentos = pendencias(estado.cirurgias, estado.hospitais, hoje, estado.demonstrativos).filter((p) => p.atrasada).length;
  incluir('pagamentos_pendentes', 'Cirurgias e demonstrativos conferidos.', `${pagamentos} pagamento(s) pendente(s) encontrado(s).`, pagamentos > 0);

  const divergencias = estado.demonstrativos.filter((d) => {
    if (valorRecebido(d) === 0) return false;
    const esperado = d.nota_liquido ?? d.valor_total;
    return Math.abs(esperado - valorRecebido(d)) >= 0.01;
  }).length;
  incluir('divergencias_valores', 'Valores esperados e recebidos comparados.', `${divergencias} divergência(s) encontrada(s).`, divergencias > 0);

  const soltos = estado.movimentos.filter((m) => m.sentido === 'entrada' && !m.demonstrativo_id).length;
  incluir('pagamentos_banco', 'Créditos do banco conferidos com as notas.', soltos ? `${soltos} crédito(s) esperando a sua confirmação na aba Banco.` : 'Nenhum crédito sem nota.', soltos > 0);

  const notas = estado.demonstrativos.filter((d) => d.tipo !== 'direto' && !d.nota_enviada_em && (!!d.nota_pedida_em || d.itens.length > 0)).length;
  incluir('notas_pendentes', 'Situação das notas fiscais verificada.', `${notas} nota(s) ainda pendente(s).`, notas > 0);

  const alertas = avisos(estado.demonstrativos, estado.cirurgias, estado.hospitais, hoje);
  const cobrancas = alertas.filter((a) => a.tipo === 'pendencia').length;
  incluir('lembretes_cobranca', 'Pendências vencidas incluídas no resumo do médico.', `${cobrancas} lembrete(s) de cobrança preparado(s).`, cobrancas > 0);
  const contador = estado.demonstrativos.filter((d) => etapaDe(d) === 'nota_pedida' &&
    alertas.some((a) => a.demonstrativo_id === d.id)).length;
  incluir('lembretes_contador', 'Pendências de nota incluídas no resumo do médico.', `${contador} lembrete(s) relacionado(s) ao contador preparado(s).`, contador > 0);
  const vencidos = estado.demonstrativos.filter((d) => d.tipo === 'hospital' && !d.exemplo &&
    etapaDe(d) === 'nota_enviada' && saldoDaNota(d) > 0 &&
    alertas.some((a) => a.demonstrativo_id === d.id && a.gravidade === 'alta')).length;
  if (vencidos) resultado.push(atividade('Pagamentos vencidos', 'Conferência de saldo necessária.',
    `${vencidos} nota(s) com saldo vencido. Confira o extrato e eventuais contestações antes de cobrar.`, true));
  return resultado;
}
