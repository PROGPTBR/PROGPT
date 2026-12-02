'use client';

import { useState } from 'react';
import { ExternalLink, KeyRound, Landmark, Mail } from 'lucide-react';

import { Botao, CARTAO, Copiavel, Passos, Selo } from '@/components/medico/ui';
import type { ConfiguracaoAreaMedica } from '@/lib/medico/configuracao';

// Passo a passo, no Super Admin, para ligar o e-mail de entrada (Resend) e o
// BTG Empresas da Área Médica. Cada passo que dá para conferir pelo servidor
// aparece com um visto quando está feito.

const LINK = 'inline-flex items-center gap-1 font-medium text-medico underline-offset-2 hover:underline';

function Externo({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={LINK}>
      {children} <ExternalLink className="h-3.5 w-3.5" aria-hidden />
    </a>
  );
}

function Variaveis({ linhas }: { linhas: string[] }) {
  return <pre className="overflow-x-auto rounded-xl bg-muted px-3 py-2 text-xs text-foreground">{linhas.join('\n')}</pre>;
}

function segredoNovo(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function AreaMedicaPassoAPasso({ configuracao }: { configuracao: ConfiguracaoAreaMedica }) {
  const { email, btg } = configuracao;
  const emailPronto = !!email.dominio && email.chave && email.segredo;
  const btgPronto = btg.client_id && btg.client_secret && btg.webhook_secret;
  const [segredo, setSegredo] = useState<string | null>(null);

  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <section className={CARTAO}>
        <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold">
          <Mail className="h-5 w-5 text-medico" aria-hidden /> E-mails dos hospitais entrando sozinhos
          {emailPronto ? <Selo cor="verde">Ligado</Selo> : <Selo cor="amarelo">Falta configurar</Selo>}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Cada médico ganha um endereço de entrada. Ele encaminha para lá os e-mails dos hospitais e o demonstrativo aparece no app, já lido. Feito uma vez, vale para todos os médicos.
        </p>
        <Passos
          itens={[
            {
              titulo: 'Ativar o recebimento de e-mails no Resend',
              feito: !!email.dominio,
              children: (
                <>
                  <p>
                    Entre no <Externo href="https://resend.com/domains">Resend</Externo> com a conta da 2B Supply. Use o domínio de recebimento que o Resend já oferece (termina em <code>.resend.app</code>) ou ative o recebimento num subdomínio da 2B Supply, por exemplo <code>entrada.2bsupply.ia.br</code>, criando no DNS o registro MX que o Resend mostrar.
                  </p>
                  {email.dominio && <Copiavel rotulo="Domínio em uso:" valor={email.dominio} />}
                </>
              ),
            },
            {
              titulo: 'Criar a chave da API',
              feito: email.chave,
              children: (
                <p>
                  Em <Externo href="https://resend.com/api-keys">API Keys</Externo>, crie uma chave com acesso total (Full access). A chave só de envio não consegue ler o e-mail recebido.
                </p>
              ),
            },
            {
              titulo: 'Criar o webhook',
              feito: email.segredo,
              children: (
                <>
                  <p>
                    Em <Externo href="https://resend.com/webhooks">Webhooks</Externo>, adicione um endpoint com o endereço abaixo e marque o evento <code>email.received</code>. Depois de salvar, copie o <strong>Signing secret</strong> (começa com <code>whsec_</code>).
                  </p>
                  <Copiavel valor={email.webhook_url} />
                </>
              ),
            },
            {
              titulo: 'Colocar os valores no servidor e publicar',
              feito: emailPronto,
              children: (
                <>
                  <p>No arquivo <code>.env</code> do servidor (pasta <code>/docker/2bsupply-ia</code>), preencha as três linhas e rode <code>docker compose up -d</code>.</p>
                  <Variaveis linhas={['RESEND_INBOUND_DOMAIN=<domínio do passo 1>', 'RESEND_API_KEY=<chave do passo 2>', 'RESEND_WEBHOOK_SECRET=<whsec_ do passo 3>']} />
                </>
              ),
            },
            {
              titulo: 'Testar',
              children: <p>Mande um e-mail qualquer para o endereço de entrada de um médico (aparece na tabela de acessos e na aba Integrações dele). Em até 1 minuto ele aparece na aba Demonstrativos para conferir.</p>,
            },
            {
              titulo: 'O médico encaminha os e-mails dos hospitais',
              children: <p>Na conta dele, aba Integrações › E-mail, há o passo a passo do Gmail, com o filtro só dos hospitais. O código de confirmação que o Gmail manda aparece lá sozinho.</p>,
            },
          ]}
        />
      </section>

      <section className={CARTAO}>
        <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold">
          <Landmark className="h-5 w-5 text-medico" aria-hidden /> Ligação com o BTG Empresas
          {btgPronto ? <Selo cor="verde">Liberada</Selo> : <Selo cor="amarelo">Falta configurar</Selo>}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          O aplicativo é da 2B Supply e serve para todos os médicos. Depois de liberado, cada médico liga a própria conta na aba Banco, só para leitura: o sistema recebe os créditos e marca o pagamento das notas sozinho.
        </p>
        <Passos
          itens={[
            {
              titulo: 'Criar o aplicativo no portal do BTG',
              children: (
                <p>
                  Entre no <Externo href="https://developers.empresas.btgpactual.com">portal de desenvolvedores do BTG Empresas</Externo> com o login do BTG Empresas da 2B Supply e crie um aplicativo. O BTG informou custo de R$ 200 pelo acesso à API: confirme a cobrança antes de pedir produção.
                </p>
              ),
            },
            {
              titulo: 'Endereço de retorno e permissão (só leitura)',
              children: (
                <>
                  <Copiavel rotulo="Redirect URI:" valor={btg.redirect_uri} />
                  <Copiavel rotulo="Escopos:" valor="openid empresas.btgpactual.com/accounts.readonly" />
                </>
              ),
            },
            {
              titulo: 'Copiar o Client ID e o Client Secret do aplicativo',
              feito: btg.client_id && btg.client_secret,
            },
            {
              titulo: 'Cadastrar o webhook dos movimentos',
              feito: btg.webhook_secret,
              children: (
                <>
                  <p>
                    No aplicativo, cadastre o webhook com o endereço abaixo e os eventos <code>transactions.credit</code> e <code>transactions.debit</code>. Como token de autorização, use um segredo gerado aqui; o mesmo valor vai no servidor.
                  </p>
                  <Copiavel rotulo="URL:" valor={btg.webhook_url} />
                  {segredo ? (
                    <Copiavel rotulo="Segredo:" valor={segredo} />
                  ) : (
                    <Botao tipo="secundario" onClick={() => setSegredo(segredoNovo())}>
                      <KeyRound className="h-4 w-4" aria-hidden /> Gerar segredo do webhook
                    </Botao>
                  )}
                </>
              ),
            },
            {
              titulo: 'Pedir a liberação para produção',
              children: (
                <p>
                  Escreva para{' '}
                  <a className={LINK} href="mailto:implantacaoempresas@btgpactual.com?subject=Libera%C3%A7%C3%A3o%20do%20aplicativo%20da%202B%20Supply%20para%20produ%C3%A7%C3%A3o">
                    implantacaoempresas@btgpactual.com
                  </a>{' '}
                  com o nome do aplicativo, o CNPJ da 2B Supply e o pedido de acesso de produção ao extrato e aos webhooks de movimentação.
                </p>
              ),
            },
            {
              titulo: 'Colocar os valores no servidor e publicar',
              feito: btgPronto,
              children: (
                <>
                  <p>No arquivo <code>.env</code> do servidor (pasta <code>/docker/2bsupply-ia</code>), preencha as três linhas e rode <code>docker compose up -d</code>.</p>
                  <Variaveis linhas={['BTG_CLIENT_ID=<do passo 3>', 'BTG_CLIENT_SECRET=<do passo 3>', 'BTG_WEBHOOK_SECRET=<segredo do passo 4>']} />
                </>
              ),
            },
            {
              titulo: 'O médico liga a conta dele',
              children: <p>Na aba Banco, ele digita o CNPJ da conta, entra com o login do BTG Empresas e autoriza a leitura. A conta aparece como Ligada e os créditos passam a chegar na hora.</p>,
            },
          ]}
        />
      </section>
    </div>
  );
}
