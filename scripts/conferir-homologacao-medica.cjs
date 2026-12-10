// Executar por stdin dentro do serviço web de homologação. Somente GET.
const { createHash } = require('node:crypto');

const APP = 'https://hml-medico.2bsupply.ia.br';
const SUPABASE = 'https://gghkicxxauppbyrxjhpx.supabase.co';
const MAILPIT = 'http://mailpit:8025/api/v1';
const FLAGS = [
  'AREA_MEDICA_AUTOMACOES', 'AREA_MEDICA_DOCUMENTOS_AUTO', 'AREA_MEDICA_FATURAMENTO_AUTO',
  'AREA_MEDICA_COBRANCA_AUTO', 'AREA_MEDICA_BTG', 'AREA_MEDICA_AVISOS',
  'AREA_MEDICA_PEDIDOS_NOTA_AUTO', 'AREA_MEDICA_LEMBRETES_CONTADOR_AUTO',
  'AREA_MEDICA_ENCAMINHAMENTO_FISCAL_AUTO', 'AREA_MEDICA_ENCAMINHAMENTO_MANUAL_AUTO',
  'AREA_MEDICA_SOLICITAR_DEMONSTRATIVO_AUTO', 'AREA_MEDICA_QUESTIONAR_DIVERGENCIA_AUTO',
];
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const emailSintetico = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9-]+\.)*(?:example\.test|example\.invalid|example\.com)$/i;
const assert = (ok, mensagem) => { if (!ok) throw new Error(mensagem); };
const msgId = (valor) => String(valor ?? '').replace(/^<|>$/g, '');

function verificarAmbiente(env, piloto) {
  assert(piloto && uuid.test(piloto), 'Informe o UUID do único piloto fictício.');
  assert(env.APP_ENV === 'production' && env.APP_URL === APP && env.NEXT_PUBLIC_APP_URL === APP
    && env.NEXT_PUBLIC_SUPABASE_URL === SUPABASE, 'Projeto Supabase ou origem diferentes da homologação autorizada.');
  assert(env.AREA_MEDICA_BTG === 'false' && env.AREA_MEDICA_AVISOS === 'false', 'BTG e avisos devem estar desligados.');
  assert(env.SMTP_HOST === 'mailpit' && env.SMTP_PORT === '1025' && env.SMTP_PASSWORD
    && env.SMTP_USER === 'captura@medico.example.test'
    && env.EMAIL_FROM === '2BSUPPLY Homologação <captura@medico.example.test>'
    && env.NODE_EXTRA_CA_CERTS === '/etc/2bsupply/mailpit-ca.pem', 'Transporte incompatível com o Compose isolado.');
  const pilotos = new Set((env.AREA_MEDICA_AUTOMACOES_PILOTOS ?? '').split(',').map((id) => id.trim().toLowerCase()).filter(Boolean));
  assert(pilotos.size === 1 && pilotos.has(piloto.toLowerCase()), 'A lista de automações deve conter somente o piloto informado.');
  const pilotosDocumentos = (env.AREA_MEDICA_DOCUMENTOS_PILOTOS ?? '').split(',').map((id) => id.trim().toLowerCase()).filter(Boolean);
  assert(pilotosDocumentos.every((id) => id === piloto.toLowerCase()), 'A lista de documentos contém outro piloto.');
  const chave = env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  assert(chave.startsWith('sb_secret_') || chave.split('.').length === 3, 'Chave de backend de homologação ausente.');
  if (!chave.startsWith('sb_secret_')) {
    let claims;
    try { claims = JSON.parse(Buffer.from(chave.split('.')[1], 'base64url').toString()); } catch { /* erro abaixo */ }
    assert(claims?.ref === 'gghkicxxauppbyrxjhpx' && claims.role === 'service_role', 'A chave legada não pertence à homologação.');
  }
  return { apikey: chave, ...(chave.startsWith('sb_secret_') ? {} : { Authorization: `Bearer ${chave}` }) };
}

async function json(url, rotulo, headers) {
  const resposta = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(8_000) });
  assert(resposta.ok, `Falha em ${rotulo} (HTTP ${resposta.status}).`);
  return resposta.json();
}

async function relatorio(piloto, env = process.env) {
  const headers = verificarAmbiente(env, piloto);
  const filtrar = (tabela, select, opcoes = {}) => {
    const parametros = new URLSearchParams({ user_id: `eq.${piloto}`, select, ...opcoes });
    return json(`${SUPABASE}/rest/v1/${tabela}?${parametros}`, tabela, headers);
  };
  const [conta, config, hospitais, agenda, execucoes, atividades, fila] = await Promise.all([
    json(`${SUPABASE}/auth/v1/admin/users/${piloto}`, 'piloto do Auth', headers),
    filtrar('medico_config', 'contador_email,documentos_auto'),
    filtrar('medico_hospitais', 'email,email_notas,email_financeiro,email_cobrancas,pedido_nota_automatico,encaminhar_nota_auto,cobrar_auto,contador_prazo,contador_intervalo,contador_limite,cobrar_tolerancia,cobrar_intervalo,cobrar_limite', { exemplo: 'eq.false', limit: '501' }),
    filtrar('medico_automacao_config', 'estado,proxima_execucao_em,ultima_execucao_em,ultimo_resultado,lock_expira_em'),
    filtrar('medico_automacao_execucoes', 'id,origem,status,iniciada_em,finalizada_em', { order: 'iniciada_em.desc', limit: '30' }),
    filtrar('medico_automacao_atividades', 'execucao_id,automacao,resultado,status,created_at', { order: 'created_at.desc', limit: '50' }),
    filtrar('medico_outbox', 'id,demonstrativo_id,hospital_id,referencia,acao,rodada,status,destinatario,provedor_id,criado_em,enviado_em,despacho_em,tentativas', { order: 'criado_em.desc', limit: '201' }),
  ]);
  assert(conta.id === piloto && config.length === 1, 'Piloto sem conta ou cadastro médico.');
  assert(hospitais.length < 501 && fila.length < 201, 'Volume acima do limite para conferência integral.');
  const cadastrados = [config[0].contador_email, ...hospitais.flatMap((h) => [h.email, h.email_notas, h.email_financeiro, h.email_cobrancas]),
    ...fila.map((item) => item.destinatario)].filter(Boolean);
  assert(cadastrados.every((email) => emailSintetico.test(email)), 'Há um destinatário fora dos domínios fictícios.');

  const capturadas = [];
  for (let start = 0; ; start += 50) {
    const pagina = await json(`${MAILPIT}/messages?start=${start}&limit=50`, 'Mailpit');
    assert(Array.isArray(pagina.messages) && Number.isInteger(pagina.total) && pagina.total <= 500, 'Captura indisponível ou acima do limite de conferência.');
    const enderecos = (lista) => (lista ?? []).map((a) => a.Address);
    for (const email of pagina.messages) {
      const destinos = [...enderecos(email.To), ...enderecos(email.Cc), ...enderecos(email.Bcc)];
      assert(destinos.length && destinos.every((e) => emailSintetico.test(e ?? '')), 'Mailpit contém destinatário fora dos domínios fictícios.');
      const registro = email.MessageID && fila.find((f) => msgId(f.provedor_id) === msgId(email.MessageID)
        || `${f.id}@2bsupply.ia.br` === msgId(email.MessageID));
      if (!registro) continue;
      const id = encodeURIComponent(email.ID);
      const cabecalhos = await json(`${MAILPIT}/message/${id}/headers`, 'cabeçalhos do Mailpit');
      const detalhe = await json(`${MAILPIT}/message/${id}`, 'metadados do Mailpit');
      const destinosDetalhe = [...enderecos(detalhe.To), ...enderecos(detalhe.Cc), ...enderecos(detalhe.Bcc)];
      assert(destinosDetalhe.length && destinosDetalhe.every((e) => emailSintetico.test(e ?? '')), 'Mensagem contém destinatário real.');
      const anexos = [];
      for (const anexo of detalhe.Attachments ?? []) {
        const binario = await fetch(`${MAILPIT}/message/${id}/part/${encodeURIComponent(anexo.PartID)}`, {
          redirect: 'error', signal: AbortSignal.timeout(8_000),
        });
        assert(binario.ok && anexo.Size <= 20 * 1024 * 1024, 'Anexo indisponível ou acima do limite de conferência.');
        const sha256 = createHash('sha256');
        for await (const parte of binario.body) sha256.update(parte);
        anexos.push({ nome: anexo.FileName, tipo: anexo.ContentType, bytes: anexo.Size, sha256: sha256.digest('hex') });
      }
      capturadas.push({
        fila_id: registro.id, message_id: email.MessageID, assunto: email.Subject, destinatarios: destinos,
        reply_to: enderecos(detalhe.ReplyTo),
        em_resposta_a: Object.entries(cabecalhos).find(([nome]) => nome.toLowerCase() === 'in-reply-to')?.[1] ?? [],
        anexos,
      });
    }
    if (start + 50 >= pagina.total) break;
  }
  const semCaptura = fila.filter((f) => f.status === 'enviado' && !capturadas.some((m) => m.fila_id === f.id));
  const capturasDuplicadas = capturadas.filter((m) => capturadas.filter((c) => c.fila_id === m.fila_id).length > 1);
  const semHorario = fila.filter((f) => f.status === 'enviado' && !f.enviado_em);
  const grupos = new Map();
  for (const item of fila) {
    const escopo = item.demonstrativo_id ?? `${item.hospital_id}:${item.referencia}`;
    const chave = JSON.stringify([escopo, item.acao, item.rodada]);
    grupos.set(chave, [...(grupos.get(chave) ?? []), item.id]);
  }
  const rodadasDuplicadas = [...grupos.values()].filter((ids) => ids.length > 1);
  const dominio = env.RESEND_INBOUND_DOMAIN?.trim();
  const replyToEsperado = dominio ? `medico-${piloto.replaceAll('-', '').toLowerCase()}@${dominio}` : null;
  return {
    projeto: 'gghkicxxauppbyrxjhpx', piloto,
    flags: Object.fromEntries(FLAGS.map((f) => [f, f === 'AREA_MEDICA_AUTOMACOES' || f === 'AREA_MEDICA_AVISOS'
      ? env[f] !== 'false' : env[f] === 'true'])),
    reply_to_esperado: replyToEsperado,
    transporte: 'mailpit:1025', configuracao: config[0], hospitais, agenda, execucoes, atividades, fila, capturadas,
    evidencias: { sem_captura: semCaptura.map((f) => f.id), capturas_duplicadas: [...new Set(capturasDuplicadas.map((m) => m.fila_id))],
      enviados_sem_horario: semHorario.map((f) => f.id), rodadas_duplicadas: rodadasDuplicadas,
      reply_to_divergente: capturadas.filter((m) => m.reply_to.length !== 1 || m.reply_to[0] !== replyToEsperado).map((m) => m.fila_id) },
  };
}

if (require.main === module || (process.argv[1] === '-' && process.env.HML_MEDICO_AUDITORIA_STDIN === '1')) {
  relatorio(process.env.HML_MEDICO_PILOTO).then((dados) => {
    console.log(JSON.stringify(dados, null, 2));
  }).catch((err) => {
    console.error('Conferência interrompida.', err instanceof TypeError ? 'Falha de rede ou formato na resposta.' : err.message);
    process.exitCode = 1;
  });
}

module.exports = { verificarAmbiente, relatorio };
