import type { TourStep } from '@/lib/onboarding/tour-steps';

// Tour de primeiro acesso da Área Médica (sub-projeto 120).
//
// Roda numa tela só (/area-medica): cada passo pede a aba pelo TOUR_ABA_EVENT
// e o AreaMedicaRoot troca a aba. O alvo dos passos de aba é o item do menu
// (lateral no computador, barra de baixo no celular), para a tela da aba
// aparecer inteira atrás do cartão. Aba que no celular fica na gaveta "Mais"
// cai no cartão centrado, sem travar.
//
// Mudou um título ou texto? Regrave a voz (scripts/gerar-voz-tour.ts grava
// também estes passos) e confira que nenhum texto cita nome de paciente.

const ROTA = '/area-medica';
const MENU = '[aria-label="Menu da Área Médica"], [aria-label="Navegação do aplicativo"]';
const nav = (aba: string) => `[data-tour="medico-nav-${aba}"]`;

export const TOUR_MEDICO: TourStep[] = [
  {
    id: 'medico-boas-vindas',
    route: ROTA,
    aba: 'visao',
    title: 'Bem-vindo à sua Área Médica',
    body: 'Em dois minutos mostramos onde fica cada coisa. Pode sair quando quiser e rever depois pelo botão "Ver o tour", no menu.',
  },
  {
    id: 'medico-saldo',
    route: ROTA,
    aba: 'visao',
    secao: 'Início',
    target: '[data-tour="medico-saldo"]',
    title: 'Quanto você tem a receber',
    body: 'A soma das notas e dos demonstrativos que ainda não foram pagos. O olho do lado esconde os valores quando alguém está perto.',
  },
  {
    id: 'medico-fazer',
    route: ROTA,
    aba: 'visao',
    secao: 'Início',
    target: '[data-tour="medico-fazer"]',
    title: 'O que fazer agora',
    body: 'Veja as notas a pedir ao contador, as notas a enviar ao hospital e as pendências de pagamento.',
  },
  {
    id: 'medico-atalhos',
    route: ROTA,
    aba: 'visao',
    secao: 'Início',
    target: '[data-tour="medico-atalhos"]',
    title: 'Atalhos do dia a dia',
    body: 'Registrar uma cirurgia, lançar o demonstrativo do hospital, avisar que o paciente pagou na hora e cobrar o hospital, a um toque.',
  },
  {
    id: 'medico-menu',
    route: ROTA,
    aba: 'visao',
    secao: 'Menu',
    target: MENU,
    title: 'Todas as seções',
    body: 'No computador o menu fica à esquerda. No celular, na barra de baixo, e o resto fica em "Mais".',
  },
  {
    id: 'medico-cirurgias',
    route: ROTA,
    aba: 'cirurgias',
    secao: 'Cirurgias',
    target: nav('cirurgias'),
    title: 'Cirurgias do mês',
    body: 'Suba aqui a planilha de sobreaviso do mês, a mesma que vai para o hospital, ou cole a lista. O sistema separa cada cirurgia e você confere antes de salvar.',
  },
  {
    id: 'medico-demonstrativos',
    route: ROTA,
    aba: 'demonstrativos',
    secao: 'Demonstrativos e notas',
    target: nav('demonstrativos'),
    title: 'Do demonstrativo ao pagamento',
    body: 'Confira o demonstrativo com as suas cirurgias. Ao registrar a nota, guarde o original e informe o valor líquido. Os envios automáticos dependem de autorização e configuração.',
  },
  {
    id: 'medico-pendencias',
    route: ROTA,
    aba: 'pendencias',
    secao: 'Pendências a cobrar',
    target: nav('pendencias'),
    title: 'O que o hospital não pagou',
    body: 'A cirurgia que passou do prazo e não veio no demonstrativo aparece aqui. A planilha de cobrança sai no modelo que o hospital aceita, e o sistema lembra quando cobrar de novo.',
  },
  {
    id: 'medico-agenda',
    route: ROTA,
    aba: 'agenda',
    secao: 'Agenda',
    target: nav('agenda'),
    title: 'Agenda de cirurgias',
    body: 'Marque as próximas cirurgias. Depois da data prevista, confirme a realização pela Agenda ou pela página Cirurgias.',
  },
  {
    id: 'medico-documentos',
    route: ROTA,
    aba: 'documentos',
    secao: 'Documentos',
    target: nav('documentos'),
    title: 'Seus documentos',
    body: 'Notas, demonstrativos e comprovantes ficam guardados aqui. Dá para tirar foto pelo celular.',
  },
  {
    id: 'medico-banco',
    route: ROTA,
    aba: 'banco',
    secao: 'Banco',
    target: nav('banco'),
    title: 'Conferência com o banco',
    body: 'Suba o extrato do mês e o sistema casa cada crédito com a nota que ele paga. As certas você confirma de uma vez.',
  },
  {
    id: 'medico-integracoes',
    route: ROTA,
    aba: 'integracoes',
    secao: 'Integrações',
    target: nav('integracoes'),
    title: 'E-mail e integrações',
    body: 'Aqui você encontra o endereço para encaminhar os e-mails do hospital e vê quais integrações estão disponíveis para sua conta.',
  },
  {
    id: 'medico-fim',
    route: ROTA,
    aba: 'visao',
    title: 'Pronto',
    body: 'Em "Como usar", no menu, veja a demonstração e o guia passo a passo. A equipe da 2B Supply está disponível pelo canal de suporte.',
  },
];

/** Evento que abre o tour de novo (botão "Ver o tour" no menu). */
export const TOUR_MEDICO_EVENT = 'progpt:tour-medico';
