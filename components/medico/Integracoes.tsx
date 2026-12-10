'use client';

import { useCallback, useEffect, useState } from 'react';
import { ArrowRight, BellRing, ExternalLink, Landmark, Loader2, Mail, MessageCircle } from 'lucide-react';
import { toast } from 'sonner';

import { filtroDosHospitais } from '@/lib/medico/gmail';

import { PassoAPassoAutomacao } from './PassoAPassoAutomacao';
import { Botao, CAMPO, CARTAO, chamar, Copiavel, Passos, ROTULO, Selo, type PropsDaAba, Info } from './ui';

// Integrações da Área Médica (sub-projeto 101): WhatsApp, e-mail e avisos fora
// da tela. O banco tem aba própria (Banco.tsx).

type Conexao = { estado: 'open' | 'connecting' | 'close'; grupos: { jid: string; nome: string }[]; configurado: boolean };

/** Conecta um WhatsApp por QR code e mostra o estado. `alvo=avisos` é o número da 2B Supply. */
export function ConexaoWhatsapp({ alvo, aoConectar }: { alvo: 'medico' | 'avisos'; aoConectar?: () => void }) {
  const [estado, setEstado] = useState<Conexao['estado'] | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const consultar = useCallback(async () => {
    const r = await chamar<Conexao>('GET', `/whatsapp?alvo=${alvo}`);
    if (!r.ok) return;
    setEstado(r.dados.estado);
    if (r.dados.estado === 'open') {
      setQr((antes) => {
        if (antes) aoConectar?.();
        return null;
      });
    }
  }, [alvo, aoConectar]);

  useEffect(() => {
    void consultar();
  }, [consultar]);

  // Com o QR na tela, confere a cada 3 s se o celular já leu.
  useEffect(() => {
    if (!qr) return;
    const t = setInterval(() => void consultar(), 3000);
    return () => clearInterval(t);
  }, [qr, consultar]);

  async function acao(nome: 'conectar' | 'desconectar') {
    if (nome === 'desconectar' && !window.confirm('Desconectar este WhatsApp?')) return;
    setOcupado(true);
    const r = await chamar<{ qr?: string | null }>('POST', '/whatsapp', { acao: nome, alvo });
    setOcupado(false);
    if (!r.ok) return void toast.error(r.mensagem);
    if (nome === 'conectar') setQr(r.dados.qr ?? null);
    else setQr(null);
    await consultar();
    if (nome === 'desconectar') aoConectar?.();
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        {estado === null ? <Selo>Verificando</Selo> : estado === 'open' ? <Selo cor="verde">Conectado</Selo> : <Selo cor="amarelo">Não conectado</Selo>}
        {estado === 'open' ? (
          <Botao tipo="secundario" ocupado={ocupado} onClick={() => acao('desconectar')}>
            Desconectar
          </Botao>
        ) : (
          <Botao ocupado={ocupado} onClick={() => acao('conectar')}>
            {qr ? 'Gerar outro QR code' : 'Conectar WhatsApp'}
          </Botao>
        )}
      </div>
      {qr && (
        <div className="mt-3 flex flex-wrap items-center gap-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={qr} alt="QR code para conectar o WhatsApp" className="h-56 w-56 rounded-xl border border-border bg-white p-2" />
          <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
            <li>Abra o WhatsApp no celular.</li>
            <li>Toque em Mais opções (ou Configurações) e em Dispositivos conectados.</li>
            <li>Toque em Conectar um dispositivo e aponte para este código.</li>
          </ol>
        </div>
      )}
    </div>
  );
}

export function Integracoes({ estado, enviar, recarregar, irPara }: PropsDaAba) {
  const { integracoes, config } = estado;
  const [form, setForm] = useState({
    medico_email: config.medico_email,
    whatsapp_numero: config.whatsapp_numero,
    chave_pix: config.chave_pix,
    avisos_email: config.avisos_email,
    avisos_whatsapp: config.avisos_whatsapp,
    lembretes_agenda: config.lembretes_agenda,
  });
  const [salvando, setSalvando] = useState(false);
  const [testando, setTestando] = useState(false);
  const [documentosAuto, setDocumentosAuto] = useState(config.documentos_auto);
  const [encaminhadores, setEncaminhadores] = useState(config.encaminhadores_documentos.join('\n'));
  const [salvandoDocumentos, setSalvandoDocumentos] = useState(false);
  async function salvarDocumentos() {
    setSalvandoDocumentos(true);
    try {
      await enviar('PUT', '/config', {
        documentos_auto: documentosAuto,
        encaminhadores_documentos: encaminhadores.split(/[\n,;]+/).map((email) => email.trim().toLowerCase()).filter(Boolean),
      }, 'Preferências de documentos salvas.');
    } finally {
      setSalvandoDocumentos(false);
    }
  }
  async function salvar() {
    setSalvando(true);
    await enviar('PUT', '/config', form, 'Dados salvos.');
    setSalvando(false);
  }

  // O número da 2B Supply que manda os avisos: o médico só vê se já está ligado.
  const [avisosLigado, setAvisosLigado] = useState<boolean | null>(null);
  useEffect(() => {
    if (!integracoes.whatsapp) return void setAvisosLigado(false);
    void chamar<Conexao>('GET', '/whatsapp?alvo=avisos').then((r) => setAvisosLigado(r.ok ? r.dados.estado === 'open' : false));
  }, [integracoes.whatsapp]);

  async function testarAviso() {
    setTestando(true);
    const r = await chamar<{ email: boolean; whatsapp: boolean }>('POST', '/avisos');
    setTestando(false);
    if (!r.ok) return void toast.error(r.mensagem);
    const canais = [r.dados.email && 'e-mail', r.dados.whatsapp && 'WhatsApp'].filter(Boolean).join(' e ');
    toast.success(`Aviso enviado por ${canais}.`);
  }

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="lg:col-span-2">
        <PassoAPassoAutomacao estado={estado} irPara={irPara} compacto />
      </div>
      <section className={CARTAO}>
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <MessageCircle className="h-5 w-5 text-medico" aria-hidden /> Seu WhatsApp <Selo>Opcional</Selo>
          <Info>Só serve para mandar a nota e o Pix ao paciente particular pelo seu próprio número. Os avisos e a agenda não dependem disso: eles chegam no seu WhatsApp vindos do número da 2B Supply.</Info>
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">Não precisa de outro celular nem de outro chip. Funciona como o WhatsApp Web: você lê um QR code com o seu celular e pronto.</p>
        {!integracoes.whatsapp ? (
          <p className="mt-3 rounded-xl bg-amber-500/10 px-3 py-2 text-sm text-amber-900 dark:text-amber-200">O WhatsApp ainda não foi ligado no servidor. Fale com a 2BSUPPLY.</p>
        ) : (
          <div className="mt-3">
            <ConexaoWhatsapp alvo="medico" aoConectar={() => void recarregar()} />
          </div>
        )}
      </section>

      <section className={CARTAO}>
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <BellRing className="h-5 w-5 text-medico" aria-hidden /> Avisos fora da tela
         <Info>Toda manhã, se houver algo parado (nota para pedir, nota para enviar, pagamento atrasado, cirurgia sem pagamento), você recebe um resumo. O aviso não leva nome de paciente.</Info></h2>
        <p className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          Número de avisos da 2BSUPPLY:{' '}
          {avisosLigado === null ? <Selo>Verificando</Selo> : avisosLigado ? <Selo cor="verde">Ligado</Selo> : <Selo cor="amarelo">Ainda não ligado</Selo>}
        </p>
        {avisosLigado === false && (
          <p className="mt-1 text-xs text-muted-foreground">Enquanto a 2B Supply liga esse número, os avisos chegam só por e-mail. Você não precisa fazer nada.</p>
        )}
        <div className="mt-3 grid gap-3">
          <label>
            <span className={ROTULO}>WhatsApp que recebe os avisos</span>
            <input value={form.whatsapp_numero} onChange={(e) => setForm({ ...form, whatsapp_numero: e.target.value })} placeholder="(21) 99999-9999" inputMode="tel" className={CAMPO} />
          </label>
          <label>
            <span className={ROTULO}>Seu e-mail (recebe os avisos e as respostas do contador e do hospital)</span>
            <input type="email" value={form.medico_email} onChange={(e) => setForm({ ...form, medico_email: e.target.value })} className={CAMPO} />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.avisos_whatsapp} onChange={(e) => setForm({ ...form, avisos_whatsapp: e.target.checked })} /> Avisar por WhatsApp
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.avisos_email} onChange={(e) => setForm({ ...form, avisos_email: e.target.checked })} /> Avisar por e-mail
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.lembretes_agenda} onChange={(e) => setForm({ ...form, lembretes_agenda: e.target.checked })} /> Na véspera, mandar a agenda das cirurgias do dia seguinte
          </label>
          <label>
            <span className={ROTULO}>Sua chave Pix (vai na cobrança ao paciente)</span>
            <input value={form.chave_pix} onChange={(e) => setForm({ ...form, chave_pix: e.target.value })} className={CAMPO} />
          </label>
          <div className="flex flex-wrap gap-2">
            <Botao ocupado={salvando} onClick={salvar}>
              Salvar
            </Botao>
            <Botao tipo="secundario" ocupado={testando} onClick={testarAviso} titulo="Envia agora o resumo de hoje, com os dados já salvos">
              Enviar aviso de teste
            </Botao>
          </div>
        </div>
      </section>


      <section className={`${CARTAO} lg:col-span-2`}>
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Mail className="h-5 w-5 text-medico" aria-hidden /> E-mail
        </h2>
        <ul className="mt-3 space-y-1 text-sm">
          <li>Faturamento agendado · {integracoes.faturamento_auto && integracoes.email_envio && integracoes.email_entrada ? 'Disponível para hospitais autorizados' : 'Indisponível'}</li>
          <li>Validação fiscal automática · {integracoes.validacao_fiscal && integracoes.faturamento_auto ? 'Verificador configurado' : 'Conferência manual'}</li>
          <li>Cobranças automáticas · {integracoes.cobranca_auto && integracoes.email_envio && integracoes.email_entrada ? 'Disponíveis com autorização e evidência da pendência' : 'Desativadas ou sem configuração'}</li>
        </ul>
        <div className="mt-2 space-y-3 text-sm">
          <div>
            <p className="font-medium">Envio automático {integracoes.email_envio ? <Selo cor="verde">Ligado</Selo> : <Selo cor="amarelo">Desligado no servidor</Selo>}</p>
            <p className="mt-0.5 text-muted-foreground">
              O pedido de nota ao contador, a nota ao hospital e a cobrança saem pelo sistema com um clique. A resposta volta para o seu e-mail e você recebe cópia do que foi enviado.
            </p>
          </div>
          <div>
            <h3 id="recebimento-de-email" tabIndex={-1} className="scroll-mt-5 font-medium">Recebimento automático <Selo cor={integracoes.email_estado === 'operacional' ? 'verde' : 'amarelo'}>{({ nao_configurado: 'Não configurado', configuracao_pendente: 'Configuração pendente', aguardando: 'Aguardando primeiro recebimento', operacional: 'Operacional', falha_autenticacao: 'Falha de autenticação do último e-mail', falha_processamento: 'Falha de processamento' })[integracoes.email_estado ?? (integracoes.email_entrada ? 'aguardando' : 'nao_configurado')]}</Selo></h3>
            <div className="my-3 grid gap-2 rounded-xl border border-border p-3">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={documentosAuto} onChange={(e) => setDocumentosAuto(e.target.checked)} /> Registrar documentos conferidos automaticamente
              </label>
              <p className="text-muted-foreground">A preferência vale quando a 2B Supply libera o cadastro automático. Os endereços cadastrados valem para os respectivos hospitais. Documentos de origem incerta vão para conferência.</p>
              <label>
                <span className={ROTULO}>Seus e-mails de encaminhamento (um por linha)</span>
                <textarea rows={2} value={encaminhadores} onChange={(e) => setEncaminhadores(e.target.value)} className={CAMPO}
                  placeholder="Seu endereço no Gmail ou Outlook" />
                <span className="text-xs text-muted-foreground">Mensagens encaminhadas só seguem automaticamente quando o remetente passa em DKIM e DMARC. Se a regra reescrever ou invalidar a autenticação, confira o original em Demonstrativos.</span>
              </label>
              <div><Botao ocupado={salvandoDocumentos} onClick={salvarDocumentos}>Salvar preferências de documentos</Botao></div>
            </div>
            <h4 id="encaminhamento-de-email" tabIndex={-1} className="mt-2 scroll-mt-5 font-medium">Encaminhamento de e-mails dos hospitais</h4>
            {integracoes.email_entrada ? (
              <EncaminharDoGmail endereco={integracoes.email_entrada} hospitais={estado.hospitais.filter((h) => !h.exemplo)} recebido={!!integracoes.email_recebido} />
            ) : (
              <p className="mt-0.5 text-muted-foreground">
                A 2B Supply está ligando o recebimento; você não precisa fazer nada agora. Quando ligar, o passo a passo aparece aqui. Enquanto isso, cole o texto do e-mail ou importe o arquivo em &quot;Novo demonstrativo&quot;.
              </p>
            )}
          </div>
        </div>
      </section>

      <section className={`${CARTAO} lg:col-span-2`}>
        <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold">
          <Landmark className="h-5 w-5 text-medico" aria-hidden /> Banco (BTG Empresas)
          {estado.conta && !estado.conta.erro ? (
            <Selo cor="verde">Ligado</Selo>
          ) : estado.conta?.erro ? (
            <Selo cor="amarelo">Conectar de novo</Selo>
          ) : integracoes.btg ? (
            <Selo cor="azul">Pronto para ligar</Selo>
          ) : (
            <Selo cor="amarelo">Homologação e validação pendentes</Selo>
          )}
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Com a conta ligada, o BTG envia movimentos para conferência. A permissão bancária é de leitura.
        </p>
        <div className="mt-3 grid gap-4 text-sm md:grid-cols-2">
          <div>
            <p className="font-medium">Antes de começar, tenha à mão</p>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-muted-foreground">
              <li>O CNPJ da conta PJ que recebe dos hospitais.</li>
              <li>O login do BTG Empresas de quem é administrador da conta.</li>
              <li>O celular com o aplicativo do BTG, caso o banco peça confirmação.</li>
            </ul>
          </div>
          <div>
            <p className="font-medium">{integracoes.btg || estado.conta ? 'Como ligar' : 'Conferência por arquivo'}</p>
            {integracoes.btg || estado.conta ? (
              <ol className="mt-1 list-decimal space-y-1 pl-5 text-muted-foreground">
                <li>Abra a aba Banco, digite o CNPJ e clique em Conectar BTG.</li>
                <li>Entre com o login do BTG Empresas na página do próprio banco.</li>
                <li>Autorize a leitura da conta. Você volta para cá com a conta Ligada.</li>
              </ol>
            ) : (
              <p className="mt-1 text-muted-foreground">
                A integração foi desenvolvida e depende de homologação, configuração e validação com o BTG. Você já pode importar um extrato OFX na aba Banco.
              </p>
            )}
          </div>
        </div>
        {irPara && (
          <div className="mt-4">
            <Botao onClick={() => irPara('banco')}>
              Abrir a aba Banco <ArrowRight className="h-4 w-4" aria-hidden />
            </Botao>
          </div>
        )}
      </section>

    </div>
  );
}

type Confirmacao = { codigo: string | null; link: string | null; recebido_em: string | null };

/** Passo a passo para o médico encaminhar do Gmail só os e-mails dos hospitais. */
function EncaminharDoGmail({ endereco, hospitais, recebido }: { endereco: string; hospitais: { nome: string; email: string; emails_demonstrativos?: string[] }[]; recebido: boolean }) {
  const [confirmacao, setConfirmacao] = useState<Confirmacao | null>(null);
  const [buscando, setBuscando] = useState(false);
  const filtro = filtroDosHospitais(hospitais.flatMap((h) => [h.email, ...(h.emails_demonstrativos ?? [])]));
  const semEmail = hospitais.filter((h) => !h.email.trim() && !h.emails_demonstrativos?.length);

  const buscar = useCallback(async () => {
    setBuscando(true);
    const r = await chamar<Confirmacao>('GET', '/email/confirmacao');
    setBuscando(false);
    if (r.ok) setConfirmacao(r.dados);
  }, []);

  useEffect(() => {
    void buscar();
  }, [buscar]);

  // Enquanto o código não chega, confere de novo a cada 15 s (por até 10 min).
  useEffect(() => {
    if (confirmacao?.codigo || confirmacao?.link) return;
    let vezes = 0;
    const t = setInterval(() => {
      vezes += 1;
      if (vezes > 40) return clearInterval(t);
      void buscar();
    }, 15000);
    return () => clearInterval(t);
  }, [confirmacao, buscar]);

  const link = 'inline-flex items-center gap-1 font-medium text-medico underline-offset-2 hover:underline';

  return (
    <div className="mt-1">
      <p className="text-muted-foreground">Os e-mails dos hospitais passam a chegar aqui sozinhos e cada demonstrativo aparece na aba Demonstrativos, já lido, para você conferir. Faça uma vez só, no computador:</p>
      <Passos
        itens={[
          { titulo: 'Copie o seu endereço de entrada', children: <Copiavel valor={endereco} /> },
          {
            titulo: 'Adicione esse endereço no Gmail',
            children: (
              <>
                <p>
                  No Gmail, clique na engrenagem › <strong>Ver todas as configurações</strong> › aba <strong>Encaminhamento e POP/IMAP</strong> › <strong>Adicionar um endereço de encaminhamento</strong>. Cole o endereço e clique em Próxima e Continuar.
                </p>
                <a href="https://mail.google.com/mail/u/0/#settings/fwdandpop" target="_blank" rel="noreferrer" className={link}>
                  Abrir essa tela do Gmail <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                </a>
                <p className="text-xs">Não ligue a opção de encaminhar uma cópia de todos os e-mails. O passo 4 manda só os dos hospitais.</p>
              </>
            ),
          },
          {
            titulo: 'Confirme com o código que o Gmail mandou',
            feito: !!(confirmacao?.codigo || confirmacao?.link),
            children: confirmacao?.codigo || confirmacao?.link ? (
              <>
                {confirmacao.codigo && <Copiavel rotulo="Código:" valor={confirmacao.codigo} />}
                <p>Cole o código no Gmail, na mesma tela, e clique em Verificar.</p>
                {confirmacao.link && (
                  <a href={confirmacao.link} target="_blank" rel="noreferrer" className={link}>
                    Ou confirme pelo link do Gmail <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                  </a>
                )}
              </>
            ) : (
              <>
                <p className="flex items-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Esperando o e-mail do Gmail. O código aparece aqui sozinho, em até 1 minuto depois do passo 2.
                </p>
                <Botao tipo="secundario" ocupado={buscando} onClick={() => void buscar()}>
                  Verificar de novo
                </Botao>
              </>
            ),
          },
          {
            titulo: 'Encaminhe só os e-mails dos hospitais',
            feito: recebido,
            children: filtro ? (
              <>
                <p>
                  Na busca do Gmail, clique no ícone de opções (à direita da busca). No campo <strong>De</strong>, cole o texto abaixo e clique em <strong>Criar filtro</strong>. Marque <strong>Encaminhar para</strong>, escolha o seu endereço de entrada e clique em <strong>Criar filtro</strong>.
                </p>
                <Copiavel rotulo="De:" valor={filtro} />
                {semEmail.length > 0 && (
                  <p className="text-xs text-amber-800 dark:text-amber-200">
                    Sem e-mail cadastrado: {semEmail.map((h) => h.nome).join(', ')}. Cadastre em Cadastros para esse hospital entrar no filtro.
                  </p>
                )}
              </>
            ) : (
              <p>Cadastre o e-mail de cada hospital em Cadastros. O texto do filtro aparece aqui.</p>
            ),
          },
          {
            titulo: 'Faça um teste',
            feito: recebido,
            children: recebido ? (
              <p>Funcionando: os e-mails já estão chegando. Cada demonstrativo novo aparece na aba Demonstrativos para você conferir.</p>
            ) : (
              <p>
                Do seu Gmail, mande um e-mail qualquer para o seu endereço de entrada (o do passo 1). Em até 1 minuto ele aparece na aba Demonstrativos, em &quot;mensagens novas&quot;, e este passo fica marcado.
              </p>
            ),
          },
        ]}
      />
      <details className="mt-3 text-sm text-muted-foreground">
        <summary className="cursor-pointer font-medium text-foreground">Usa Outlook ou outro e-mail?</summary>
        <p className="mt-1">
          No Outlook: Configurações › E-mail › Regras › Adicionar nova regra. Condição: <strong>De</strong>, com o e-mail de cada hospital. Ação: <strong>Encaminhar para</strong>, com o seu endereço de entrada. Salve. Em outros provedores, procure por &quot;regra&quot; ou &quot;filtro&quot; de encaminhamento.
        </p>
      </details>
      <details className="mt-2 text-sm text-muted-foreground">
        <summary className="cursor-pointer font-medium text-foreground">O código não apareceu?</summary>
        <ul className="mt-1 list-disc space-y-1 pl-5">
          <li>Confira se colou o endereço inteiro no Gmail, sem espaço no começo ou no fim.</li>
          <li>Espere 2 minutos e clique em Verificar de novo.</li>
          <li>Se ainda assim não vier, fale com a 2B Supply pelo botão de ajuda: a equipe confere do lado do servidor.</li>
        </ul>
      </details>
    </div>
  );
}
