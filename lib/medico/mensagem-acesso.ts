// Mensagem de acesso da Área Médica (sub-projeto 119). PURA.
//
// Quando a equipe gera a senha temporária em /plataforma/area-medica, o painel
// monta a mensagem inteira para o médico: endereço, e-mail, senha, o que já
// está lançado e o que falta configurar. A equipe envia por e-mail.

export type DadosDaMensagem = {
  nome: string;
  email: string;
  senha: string;
  /** Endereço de entrada, ex.: https://2bsupply.ia.br/medicos */
  link: string;
  hospitais: number;
  cirurgias: number;
  demonstrativos: number;
  /** O e-mail do contador já está cadastrado. */
  contador: boolean;
  /** Endereço para onde ele encaminha os e-mails do hospital (null se o recebimento está desligado). */
  emailEntrada: string | null;
};

function plural(n: number, um: string, varios: string): string {
  return `${n} ${n === 1 ? um : varios}`;
}

export function mensagemDeAcesso(d: DadosDaMensagem): string {
  const nome = d.nome.trim() || 'Doutor(a)';
  const linhas: string[] = [];
  linhas.push(`${nome}, sua Área Médica já está pronta.`);
  linhas.push('');
  linhas.push('*Seu acesso*');
  linhas.push(`Endereço: ${d.link}`);
  linhas.push(`E-mail: ${d.email}`);
  linhas.push(`Senha temporária: ${d.senha}`);
  linhas.push('No primeiro acesso o sistema pede para você criar a sua própria senha.');

  const lancado: string[] = [];
  if (d.hospitais > 0) lancado.push(plural(d.hospitais, 'hospital cadastrado', 'hospitais cadastrados'));
  if (d.cirurgias > 0) lancado.push(plural(d.cirurgias, 'cirurgia lançada', 'cirurgias lançadas'));
  if (d.demonstrativos > 0) lancado.push(plural(d.demonstrativos, 'demonstrativo ou nota acompanhado', 'demonstrativos e notas acompanhados'));
  if (lancado.length > 0) {
    linhas.push('');
    linhas.push('*Já lançamos*');
    for (const l of lancado) linhas.push(`• ${l}`);
  }

  const falta: string[] = [];
  if (!d.contador) falta.push('Cadastre o e-mail do seu contador para preparar os pedidos de nota.');
  if (d.emailEntrada) falta.push(`Encaminhar os e-mails do hospital para ${d.emailEntrada}. Basta uma regra de encaminhamento no seu e-mail. O processamento automático depende da liberação da conta e do remetente.`);
  if (falta.length > 0) {
    linhas.push('');
    linhas.push(`*Para concluir a configuração, ${falta.length === 1 ? 'falta 1 coisa' : `faltam ${falta.length} coisas`}*`);
    falta.forEach((f, i) => linhas.push(`${i + 1}. ${f}`));
  }
  linhas.push('');
  linhas.push('Todo mês, é só subir no app a planilha de cirurgias que vai para o hospital.');
  return linhas.join('\n');
}
