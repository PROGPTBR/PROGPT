# Área Médica: o que precisa para subir em produção

## Publicação do processamento de documentos

1. Faça backup e confirme que a migration anterior de gerenciamento de dados está aplicada. Aplique `20261204164507_area_medica_processamento_documentos.sql` antes da imagem nova. Ela adiciona a fila e o registro de uploads sem mudar as preferências dos médicos existentes.
2. Suba a imagem com `AREA_MEDICA_DOCUMENTOS_AUTO=false` ou sem essa variável. O webhook continua recebendo e o agendador continua arquivando, preparando a conferência e executando as verificações já existentes. A variável `AREA_MEDICA_AUTOMACOES` continua controlando as verificações e a leitura agendada.
3. Para o piloto, configure `AREA_MEDICA_AUTOMACOES_PILOTOS` com o UUID da conta de teste e ligue `AREA_MEDICA_DOCUMENTOS_AUTO`. A lista geral vazia bloqueia a execução automática. A lista opcional `AREA_MEDICA_DOCUMENTOS_PILOTOS` pode restringir ainda mais o cadastro de documentos.
4. Na conta `medico.teste@2bsupply.ia.br`, cadastre o Hospital Itaipu manualmente em **Cadastros**, com o endereço usado no teste. Em **Integrações → E-mail**, ligue o registro automático e, se for encaminhar, cadastre o endereço Gmail ou Outlook usado para encaminhar. Ative também as verificações da Área Médica. O remetente do hospital só autoriza linhas desse hospital. O encaminhador deve ter sido cadastrado pelo médico e passar na autenticação para o endereço que o Resend identifica como remetente.
5. Envie o XLSX de cirurgias ao alias da conta de teste e aguarde a rodada com o médico deslogado. Confira os cinco procedimentos e o total de R$ 10.000,00. Envie um demonstrativo com autorizações de R$ 7.000,00 e, depois, um complementar de outra competência com os R$ 3.000,00 pendentes. Use a mesma guia, paciente, procedimento e data nos demonstrativos. Reenvie um arquivo e confirme que ele não foi lançado novamente. Envie também um documento de origem não autorizada e confira se ele fica em revisão.

DMARC e DKIM precisam estar válidos segundo o Resend. Um encaminhamento automático pode conservar a assinatura DKIM do hospital, mesmo com SPF alterado. Se o provedor reescrever o remetente, o endereço autenticado precisa ser o encaminhador cadastrado. Encaminhamentos que perdem a autenticação, mensagens sem evidência e anexos ambíguos ficam em conferência. O painel permite reprocessar entradas abertas depois de ajustar a configuração.

Para rollback, desligue `AREA_MEDICA_DOCUMENTOS_AUTO` e pare a imagem nova antes de subir a anterior. Mantenha o schema. Entradas abertas gravadas pela versão anterior voltam à fila quando a versão nova retorna e são reavaliadas com a autenticação do Resend, quando disponível. Se o original deixou de estar disponível no provedor, será necessário reencaminhá-lo. O reset bloqueia mensagens já descartadas e o reenvio de originais idênticos que passaram pelo novo fluxo. Os uploads cancelados mantêm uma referência técnica para limpeza, mesmo se o objeto chegar com atraso.

Para quem cuida do servidor de produção da 2BSUPPLY.IA.

**Atualização de 24/11/2026: publicado.** O `main` foi levado para a branch `deploy-hostinger`, a imagem foi reconstruída no VPS e as seções 1, 2 (Evolution e SMTP) e 3.1 a 3.3 estão feitas. Continuam pendentes as variáveis listadas como ausentes no container (ver `CLAUDE.md`, seção Stack) e o BTG.

O código está todo na branch `main` (último commit: "primeiro acesso do médico com senha temporária" e os seguintes). O servidor de produção ainda roda uma versão de 16/11/2026, sem a Área Médica: `https://2bsupply.ia.br/medicos` responde 404.

O que falta é publicar o `main`, criar duas variáveis de ambiente e conferir quatro pontos da plataforma. O banco de dados já está pronto.

## 1. Publicar

Nada mudou no jeito de construir: o `Dockerfile` da raiz continua valendo (Node 22, `npm ci`, `npm run build`, saída `standalone`).

- Porta: `PORT` (padrão 3000), com `HOSTNAME=0.0.0.0`.
- `NEXT_PUBLIC_SUPABASE_URL` e `NEXT_PUBLIC_SUPABASE_ANON_KEY` precisam existir **na hora do build** (são `ARG` no Dockerfile), não só na execução.
- Uma dependência nova entrou no `package.json`: `jszip`. O `npm ci` resolve.

Depois de publicar, confira:

| Endereço | Resposta esperada |
|---|---|
| `GET /medicos` | 200 (entrada dos médicos) |
| `GET /area-medica` sem login | redireciona para `/medicos?next=/area-medica` |
| `GET /api/medico` sem login | 401 |
| `POST /api/medico/whatsapp/webhook` sem token | 401 |

## 2. Variáveis de ambiente

### Novas

Os valores estão no arquivo `area-medica-variaveis.env`, entregue à parte. Ele contém segredo e não está no repositório.

| Variável | Obrigatória | Para que serve |
|---|---|---|
| `EVOLUTION_API_URL` | sim | Servidor da Evolution API (WhatsApp). Sem ela o WhatsApp fica desligado e a tela avisa. |
| `EVOLUTION_API_KEY` | sim | Chave **global** da Evolution. O mesmo servidor atende outros sistemas; o código só cria e altera instâncias com prefixo `medico-` e a instância de avisos. |
| `EVOLUTION_INSTANCE_AVISOS` | não | Nome da instância que envia os avisos diários. Padrão: `2bsupply-avisos`. |
| `AREA_MEDICA_AVISOS` | não | `false` desliga os avisos diários. |
| `AREA_MEDICA_AUTOMACOES` | não | `false` desliga as verificações agendadas. Por padrão ficam ligadas quando `APP_ENV=production`. |
| `BTG_CLIENT_ID` | depois | Aplicativo no portal do BTG Empresas. Sem as três `BTG_*`, a ligação com o banco fica desligada e a tela diz que aguarda liberação. |
| `BTG_CLIENT_SECRET` | depois | Idem. |
| `BTG_WEBHOOK_SECRET` | depois | Segredo do webhook cadastrado no portal do BTG. |
| `BTG_REDIRECT_URI` | não | Padrão: `https://2bsupply.ia.br/api/medico/btg/callback`. Tem de ser igual ao cadastrado no BTG. |

### Já existentes: conferir

| Variável | O que conferir |
|---|---|
| `APP_ENV` | Tem de ser `production`. O agendador interno só liga com esse valor. |
| `APP_URL` | Tem de ser `https://2bsupply.ia.br`. É o endereço que vai nos e-mails, no convite do médico e no aviso diário. O domínio antigo `progpt.com.br` redireciona, e um webhook (POST) não segue redirecionamento. |
| `APP_SECRET` | Tem de existir e **não pode mudar** depois. Dele saem os tokens internos (webhook do WhatsApp, agendador) e a chave que cifra a autorização do BTG. Se mudar, os médicos precisam reconectar o WhatsApp e o banco. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` | Envio de e-mail em nome do médico e aviso diário. |
| `RESEND_API_KEY`, `RESEND_INBOUND_DOMAIN`, `RESEND_WEBHOOK_SECRET` | Recebimento de e-mail (o médico encaminha o demonstrativo do hospital). Sem elas, só essa função fica desligada. |
| `OPENAI_API_KEY`, `OPENAI_MODEL_GENERATION` | Leitura por IA das mensagens e dos demonstrativos. |
| `SUPABASE_SERVICE_ROLE_KEY` | Todas as rotas da Área Médica leem o banco por ela. |

## 3. Pontos da plataforma

### 3.1 Cabeçalhos do proxy (nginx)

O sistema monta o endereço público do webhook do WhatsApp a partir dos cabeçalhos do pedido. O nginx precisa repassar:

```nginx
proxy_set_header Host              $host;
proxy_set_header X-Forwarded-Host  $host;
proxy_set_header X-Forwarded-Proto $scheme;
```

Sem isso o sistema cai no `APP_URL`, que funciona se estiver correto.

### 3.2 Tamanho do upload

Há envios de até 25 MB (PDF de demonstrativo) e 10 MB (anexo da nota). O padrão do nginx é 1 MB:

```nginx
client_max_body_size 30m;
```

### 3.3 Tempo de resposta

A leitura por IA e a busca de grupos do WhatsApp podem levar até 60 segundos:

```nginx
proxy_read_timeout 120s;
```

### 3.4 Agendador (avisos diários e renovação do BTG)

O sistema tem um agendador interno (`instrumentation.ts`), que roda a cada 15 minutos enquanto o processo estiver de pé. Ele renova a autorização do BTG, executa as verificações da automação médica que estiverem vencidas e, entre 8h e 12h de Brasília, envia os avisos do dia.

**Se o processo é de longa duração** (container ou `next start` sempre ligado), não há nada a fazer.

**Se a plataforma desliga o processo quando não há tráfego**, o agendador interno não é confiável. Nesse caso, agende uma chamada externa de hora em hora:

```bash
curl -X POST https://2bsupply.ia.br/api/medico/avisos \
  -H "x-area-medica-token: <token>"
```

O token sai do `APP_SECRET` de produção:

```bash
APP_SECRET='<valor de produção>' npm run medico:token
```

A chamada pode repetir sem risco: cada médico recebe no máximo um aviso por dia. Com mais de uma réplica também não duplica.

## 4. Banco de dados

Aplique também a migration `00000000000079_area_medica_automacoes.sql`. Ela cria somente as tabelas de configuração, execuções e histórico da automação; não altera nem remove dados existentes.

Para um ambiente novo, aplique em ordem os arquivos `supabase/migrations/00000000000066_*.sql` até `00000000000070_*.sql` com `node scripts/apply-migration.cjs <arquivo>`.

## 5. Endereços que serviços de fora chamam

Precisam estar acessíveis pela internet, sem login. Nenhum passa pelo `middleware.ts`.

| Endereço | Quem chama | Como é protegido |
|---|---|---|
| `POST /api/medico/whatsapp/webhook?token=...` | Evolution API | Token na URL, derivado do `APP_SECRET`. O sistema cadastra sozinho quando o médico conecta o WhatsApp. |
| `POST /api/medico/btg/webhook` | BTG Empresas | `Authorization: Bearer <BTG_WEBHOOK_SECRET>`. Cadastrar no portal do BTG. |
| `GET /api/medico/btg/callback` | BTG (volta do login) | Sessão do usuário mais `state` assinado. Cadastrar no portal do BTG como endereço de retorno. |
| `POST /api/proc2pay/inbound` ou `/api/assistants/comprador/inbound` | Resend | Assinatura Svix. Já existem; passaram a tratar também os e-mails da Área Médica (`medico-<id>@<domínio>`). Nada a cadastrar de novo. |
| `POST /api/medico/avisos` | Agendador externo, se houver | Cabeçalho `x-area-medica-token`. |

## 6. Supabase Auth

No painel do Supabase, em Authentication → URL Configuration:

- **Site URL:** `https://2bsupply.ia.br`
- **Redirect URLs:** incluir `https://2bsupply.ia.br/**`

O convite do médico por e-mail usa o link `/auth/callback?next=/reset-password`. Com o domínio antigo configurado, o link do convite abre no endereço errado.

## 7. Depois de publicar

Estes passos são da 2B Supply, não do servidor:

1. Entrar como super admin em `/area-medica`, aba Integrações, e conectar por QR code o **número que envia os avisos**.
2. Cadastrar o médico: `npm run medico:criar -- email@do.medico` (gera senha temporária; no primeiro acesso ele cria a dele), ou convidar pelo quadro "Quem tem acesso" na mesma aba.
3. BTG: criar o aplicativo em `developers.empresas.btgpactual.com`, com os escopos `openid` e `empresas.btgpactual.com/accounts.readonly`, os dois endereços da seção 5 e os eventos `transactions.credit` e `transactions.debit`. Pedir produção a `implantacaoempresas@btgpactual.com` e preencher as três variáveis `BTG_*`.

## 8. O que ainda não foi testado em produção

- Leitura do grupo de WhatsApp pelo webhook (exige endereço público).
- Envio real de e-mail em nome do médico e o e-mail de convite.
- Recebimento de e-mail pelo endereço `medico-<id>@`.
- Ligação com o BTG (sem credencial; escrita em cima da documentação oficial e dos exemplos de aviso que ela traz).

O restante foi validado contra o banco de produção e, na parte do WhatsApp, contra o servidor da Evolution: criação de instância e QR code.
# Piloto de conciliação e faturamento

Aplique primeiro as migrations locais abaixo, em ordem, em um ambiente de homologação com backup verificado. A imagem nova depende das colunas e RPCs criadas por elas.

1. `20261207192440_area_medica_financeiro_seguro.sql`
2. `20261207192903_area_medica_cadastro_hospital.sql`
3. `20261207193059_area_medica_outbox.sql`

Na VPS Hostinger, preserve `APP_SECRET` e injete as credenciais de Supabase no runtime. Mantenha `AREA_MEDICA_BTG=false` e `AREA_MEDICA_FATURAMENTO_AUTO=false` no primeiro deploy. O processo Node deve ficar ativo com `APP_ENV=production` e `AREA_MEDICA_AUTOMACOES` diferente de `false` para a rotina agendada. O endpoint `POST /api/medico/avisos` aceita apenas o token interno para a execução sem sessão. Use-o como alternativa quando não houver um processo contínuo. Para desligar avisos da rotina em homologação, configure também `AREA_MEDICA_AVISOS=false`.

Para o piloto de faturamento, use uma cópia de homologação com caixa SMTP que capture e-mails sem entrega externa, Resend inbound de testes e contatos fictícios. A solicitação automática exige `AREA_MEDICA_FATURAMENTO_AUTO=true`, automação ativa e permissão explícita no hospital. O envio usa `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `EMAIL_FROM` alinhado à caixa autenticada e `RESEND_INBOUND_DOMAIN` para o Reply-To exclusivo do médico. Se o SMTP der resposta temporária explícita, a fila permite até três tentativas. Resultado incerto vai para revisão para evitar reenvio após possível aceite.

## Roteiro de homologação sem destinatários reais

1. Crie dois médicos fictícios. Cadastre um hospital e um contador para o primeiro. Tente cadastrar novamente o hospital com acentuação e caixa diferentes. Confira a rejeição e repita com o segundo médico para validar o isolamento.
2. Importe a planilha de cirurgias e encaminhe o demonstrativo fictício pelo Resend. Confira a conciliação autorizada e a revisão de linhas divergentes. Reenvie o anexo para confirmar que não cria um demonstrativo adicional.
3. Cadastre CNPJ e razão social fictícios do hospital, autorize a solicitação automática, habilite o piloto e saia da conta. Confirme na caixa SMTP de captura que duas rodadas enviam somente uma solicitação. Simule uma resposta SMTP temporária e uma conexão interrompida após o envio. Confira o histórico da fila antes de decidir qualquer reenvio.
4. Responda como o contador do ambiente de teste, mantendo a referência `[2B-…]` no assunto. Envie a nota em PDF. Confirme que a referência e o remetente servem para sugerir um vínculo. Confira o original, use **Vincular nota após conferência**, valide que um valor bruto divergente é rejeitado e encaminhe pelo fluxo manual para a caixa de captura.
5. Registre duas notas de R$ 100 e R$ 80. Importe um OFX BRL com crédito de R$ 100 e FITID original. Aloque R$ 60 na primeira nota e R$ 40 na segunda. Confira R$ 40 de saldo em cada uma. Reimporte o mesmo arquivo e outro extrato sobreposto com a mesma conta e FITID. O movimento não deve reaparecer.
6. Importe outro crédito de R$ 40 e quite a primeira nota. Confira que ela saiu dos vencidos e que a segunda continua com saldo. Estorne a última alocação e confira a reabertura e o histórico. Use duas notas do mesmo valor para verificar que o banco não escolhe uma nota sozinho.
7. Confira a data do último lançamento importado. O número não comprova a cobertura do extrato e, por isso, os vencidos permanecem para revisão. Neste piloto nenhum lembrete de cobrança é enviado automaticamente ao hospital.

Se precisar voltar a imagem, desligue faturamento automático e BTG. Preserve as migrations e as tabelas novas. A versão anterior ignora alocações e pode exibir saldo incorreto ou executar a baixa antiga do BTG. Mantenha as alterações financeiras suspensas até retomar uma imagem compatível.

## Fluxo de e-mail da segunda etapa

Aplique também `20261207194800_area_medica_fluxo_email.sql` e `20261207200738_area_medica_reserva_agendador.sql`, nessa ordem e antes da imagem. Comece com `AREA_MEDICA_FATURAMENTO_AUTO=false`, `AREA_MEDICA_COBRANCA_AUTO=false` e `AREA_MEDICA_BTG=false`. O agendador interno e a rota autenticada de avisos usam a mesma reserva no Postgres. Configure `APP_ENV=production`, `APP_SECRET`, Supabase, SMTP e Resend conforme o guia. Para a homologação, use SMTP de captura com saída externa bloqueada e aliases/contatos fictícios.

O verificador fiscal é uma integração separada. Configure `AREA_MEDICA_VALIDACAO_FISCAL_URL` e `AREA_MEDICA_VALIDACAO_FISCAL_TOKEN` somente após homologar a origem fiscal e a política de dados. O endpoint HTTPS recebe `POST {"chave":"..." }` e retorna `chave`, `sha256` dos bytes do XML oficial, `situacao` (`autorizada`, `cancelada`, `substituida` ou `desconhecida`), `emitenteCnpj`, `tomadorCnpj`, `tomadorRazaoSocial`, `numero`, `emitidaEm` (AAAA-MM-DD), `brutoCentavos` e `liquidoCentavos`. O serviço precisa consultar a fonte fiscal autorizada e reportar o estado atual do documento. A aplicação envia apenas a chave e compara o retorno com o original e o cadastro. Um serviço que apenas repete metadados do anexo é insuficiente. PDFs, outros layouts e retornos divergentes ficam para conferência.

Após aprovar o piloto, autorize separadamente no cadastro de cada hospital pedidos de nota, encaminhamento e cobranças. A régua começa com um dia de tolerância, sete entre contatos e três tentativas. Uma cobrança financeira exige extrato com período conferido e declaração de que cobre os canais de recebimento. Atualize a cobertura até a véspera e confirme a alocação dos créditos. A declaração é válida por até 24 horas e uma importação posterior exige nova conferência. A data do último movimento é apenas informativa. Uma resposta atribuída ao hospital suspende a cobrança até a revisão.

Os testes de Storage e do fluxo integrado usam exclusivamente `http://127.0.0.1:54321`. Aplique a cadeia de migrations médicas num projeto local descartável e injete a service role local via `MEDICO_TEST_LOCAL_SERVICE_ROLE` apenas no processo de teste. Execute `npm test -- tests/lib/medico/dados-storage-local.test.ts`. O cenário usa planilha e PDFs fictícios, XML verificado por resposta simulada e SMTP capturado em memória. Exercite também o relay SMTP de homologação antes do deploy. Resultados SMTP incertos entram em revisão, pois não há como cancelar uma entrega já aceita.

## Homologação isolada em hml-medico.2bsupply.ia.br

Use o [Compose de homologação](../../compose.hml.yaml), o [modelo de variáveis](../../.env.hml.example) e o [virtual host Nginx](homologacao/nginx.hml-medico.conf). Use um projeto Supabase de homologação com usuários e documentos fictícios, uma configuração Resend inbound separada e o mesmo domínio nos redirects do Supabase Auth e no widget Turnstile. Confirme DNS, TLS e os IPs de acesso da equipe. O virtual host publica somente o webhook do Resend fora da lista de IPs. A interface Mailpit fica em loopback e pode ser aberta via túnel SSH.

### Checkout e backup

Execute na VPS após disponibilizar o SHA aprovado na branch. Use `PGSERVICE=2bsupply_medico_hml` com conexão direta ou pooler de sessão do **projeto de homologação**, e credenciais em arquivos protegidos. Confirme a referência do projeto no painel.

```bash
set -euo pipefail
umask 077
PROD=/docker/2bsupply-ia
HML=/docker/2bsupply-medico-hml
git -C "$PROD" status --short --branch
git -C "$PROD" rev-parse HEAD
(cd "$PROD" && docker compose config --services && docker compose ps)

read -r -p 'SHA aprovado: ' SHA
git clone --branch homologacao-area-medica "$(git -C "$PROD" remote get-url origin)" "$HML"
cd "$HML"
git merge-base --is-ancestor "$SHA" origin/homologacao-area-medica
git checkout --detach "$SHA"
test -z "$(git status --porcelain)"
BACKUP="$HOME/backups/2bsupply-medico-hml/$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$BACKUP"
PGSERVICE=2bsupply_medico_hml pg_dump -Fc --no-owner --no-privileges -f "$BACKUP/before.dump"
pg_restore --list "$BACKUP/before.dump" > "$BACKUP/before.contents"
```

Em uma atualização, confira a imagem anterior e faça backup privado do Compose, das configurações e dos objetos de Storage. O dump cobre os metadados de Storage. Guarde os arquivos binários separadamente e verifique a restauração. Em um projeto novo, registre quais buckets precisam ser criados pela cadeia de migrations.

### Migrations de homologação

Para um projeto Supabase vazio, siga o [bootstrap completo da branch de homologação](homologacao/bootstrap-supabase.md). Ele aplica as 91 migrations por nome completo e configura as permissões explícitas da Data API. Para uma base inicializada por esse procedimento, confira primeiro `bootstrap_area_medica.arquivos`. Qualquer migration incremental precisa ser revisada de acordo com o registro usado no ambiente.

```bash
PGSERVICE=2bsupply_medico_hml psql -X -v ON_ERROR_STOP=1 <<'SQL'
select relname, relrowsecurity as rls from pg_class
  where relnamespace = 'public'::regnamespace and relname in
    ('medico_entradas','medico_outbox','medico_alocacoes','medico_extratos_importados');
select has_function_privilege('authenticated',
  'public.autorizar_despacho_cobranca_medica(uuid,uuid,uuid,text,bigint)', 'EXECUTE') as auth_exec,
  has_function_privilege('service_role',
  'public.autorizar_despacho_cobranca_medica(uuid,uuid,uuid,text,bigint)', 'EXECUTE') as backend_exec;
SQL
```

As quatro tabelas devem ter RLS ativa. A segunda consulta deve retornar `false` e `true`. A migration de despacho preserva as linhas da outbox e adiciona dois campos de reserva e despacho, duas RPCs exclusivas da service role e um ajuste no gatilho de cancelamento. As transações bloqueiam a nota antes da linha da fila e liberam os locks antes do SMTP. Pare qualquer worker anterior durante a troca de versão.

### Mailpit, TLS e aplicação

```bash
umask 077
mkdir -p .hml-tls
openssl req -x509 -newkey rsa:2048 -nodes -days 90 \
  -subj '/CN=2BSUPPLY HML SMTP CA' -addext 'basicConstraints=critical,CA:TRUE' \
  -addext 'keyUsage=critical,keyCertSign,cRLSign' -out .hml-tls/ca.pem -keyout .hml-tls/ca.key
openssl req -new -newkey rsa:2048 -nodes -subj '/CN=mailpit' \
  -out .hml-tls/mailpit.csr -keyout .hml-tls/mailpit.key
printf 'subjectAltName=DNS:mailpit\nextendedKeyUsage=serverAuth\n' > .hml-tls/mailpit.ext
openssl x509 -req -days 90 -in .hml-tls/mailpit.csr \
  -CA .hml-tls/ca.pem -CAkey .hml-tls/ca.key -CAcreateserial \
  -extfile .hml-tls/mailpit.ext -out .hml-tls/mailpit.pem
chmod 644 .hml-tls/ca.pem .hml-tls/mailpit.pem
chmod 600 .hml-tls/*.key
docker pull axllent/mailpit:v1.33.1
docker pull nginx:1.28-alpine
cp -n .env.hml.example .env.hml
chmod 600 .env.hml
docker image inspect axllent/mailpit:v1.33.1 --format '{{index .RepoDigests 0}}'
docker image inspect nginx:1.28-alpine --format '{{index .RepoDigests 0}}'
"${EDITOR:-vi}" .env.hml
```

Confira os digests em `HML_MAILPIT_IMAGE` e `HML_MAILPIT_UI_IMAGE`. Gere `HML_SMTP_PASSWORD` com `openssl rand -hex 24` e guarde no arquivo privado. Preencha as chaves apenas dos serviços de homologação. Mantenha `AREA_MEDICA_FATURAMENTO_AUTO=false`, `AREA_MEDICA_COBRANCA_AUTO=false` e a lista vazia na primeira subida. O Compose usa somente Mailpit para SMTP, exige STARTTLS, bloqueia relay externo pela rede isolada e mantém BTG e avisos desligados. Um proxy HTTP publica a interface Mailpit em loopback. O remetente de captura é `captura@medico.example.test`. Fora da homologação, o transporte previsto permanece Titan/HostGator, com `SMTP_USER=comercial@2bsupply.com.br` e `EMAIL_FROM` alinhado à caixa. Use `RESEND_INBOUND_DOMAIN`, `RESEND_API_KEY` e `RESEND_WEBHOOK_SECRET` para entrada. Registre somente o evento `email.received` no endpoint público do exemplo.

```bash
export HML_IMAGE_TAG="$(git rev-parse --short=12 HEAD)"
dc() { docker compose -p 2bsupply-medico-hml --env-file .env.hml -f compose.hml.yaml "$@"; }
dc config --quiet
anterior="$(dc ps -q web)"
if [ -n "$anterior" ]; then
  docker image tag "$(docker inspect --format '{{.Image}}' "$anterior")" 2bsupply-medico-hml:rollback
  dc stop web
fi
dc build web
dc up -d --no-build --wait
dc ps
dc logs --tail=150 web mailpit mailpit-ui

sudo install -m 644 docs/product/homologacao/nginx.hml-medico.conf /etc/nginx/sites-available/hml-medico
sudoedit /etc/nginx/sites-available/hml-medico
sudo ln -sfn /etc/nginx/sites-available/hml-medico /etc/nginx/sites-enabled/hml-medico
sudo nginx -t
sudo systemctl reload nginx
```

Instale o certificado HTTPS do domínio antes do `nginx -t`. A CA do Mailpit serve apenas para o SMTP interno. Para abrir a captura localmente, use `ssh -N -L 8025:127.0.0.1:8025 usuario@vps`. Acesse `http://127.0.0.1:8025`.

### Primeiro acesso com originais já guardados

Esta atualização é de aplicação. Use o Supabase de homologação já inicializado e o Compose existente com Mailpit. Mantenha faturamento e cobrança automáticos desligados durante a conferência. O serviço de leitura prepara prévias na etapa Documentos. A gravação da importação precisa da confirmação do médico.

No checkout de homologação da VPS, após disponibilizar o commit aprovado:

```bash
git status --short --branch
git switch homologacao-area-medica
git pull --ff-only origin homologacao-area-medica
test "$(git rev-parse HEAD)" = "$SHA_APROVADO"
dc() { docker compose -p 2bsupply-medico-hml --env-file .env.hml -f compose.hml.yaml "$@"; }
anterior="$(dc ps -q web)"
docker image tag "$(docker inspect --format '{{.Image}}' "$anterior")" 2bsupply-medico-hml:rollback-onboarding
export HML_IMAGE_TAG="$(git rev-parse --short=12 HEAD)"
dc config --quiet
dc build web
dc up -d --no-deps --no-build --wait web
dc logs --tail=100 web
```

Use uma conta fictícia exclusiva para o teste. Preencha o Hospital Itaipu com um e-mail de `example.invalid` e confirme o salvamento por **Continuar**. Volte ao passo Hospitais e confirme que há um único cadastro. Anexe `01_planilha_cirurgias_teste.xlsx` e `02_demonstrativo_novembro_teste.pdf` de `tests/fixtures/medico`. Confirme primeiro a prévia das cinco cirurgias com R$ 10.000,00 previstos. Confirme a prévia do PDF com R$ 7.000,00 autorizados e três procedimentos conciliados. Na competência de novembro de 2026, confira os dois procedimentos restantes no controle de pendências.

Confira que os originais continuam disponíveis, que a mesma planilha no importador manual é reconhecida como duplicada e que o mesmo PDF em evento de entrada fictício não cria um segundo demonstrativo. Em uma conta fictícia separada, anexe primeiro o PDF, confirme que ele pede conferência sem cirurgias correspondentes, importe a planilha e use **Reprocessar original**. Use uma segunda sessão para verificar que o documento e a importação estão inacessíveis fora da conta proprietária. Mantenha o SMTP direcionado ao Mailpit e confira que a confirmação das importações não acrescentou mensagens à caixa. Para simular a entrada, use o webhook do sandbox de homologação ou o teste local com evento e anexo simulados.

Para voltar em homologação:

```bash
HML_IMAGE_TAG=rollback-onboarding dc up -d --no-deps --no-build --pull never --force-recreate --wait web
dc ps
```

Em produção, depois da aprovação, preserve a imagem atual, o Compose, as variáveis e os webhooks. Promova somente o commit aprovado pelo fluxo vigente de `deploy-hostinger`. Fixe o contexto de build no SHA aprovado, prepare a imagem e recrie somente o serviço da aplicação. Não há migration nem mudança de flag exigida por esta atualização. Para rollback, recrie o serviço com o identificador da imagem imediatamente anterior a esta atualização e o Compose original, sem build e sem pull. As importações confirmadas usam o schema já publicado e devem continuar gravadas. Verifique o histórico e os originais após a troca. Não use para esse rollback uma imagem de antes das seis migrations da automação médica.

### Testes de aceitação

1. Com as flags desligadas, abra `/area-medica` autenticado e confira o Banco. Sem sessão, `GET /api/medico/banco` deve recusar acesso. Com sessão, `GET /api/medico/btg/conectar` deve retornar `503 sem_btg`. `POST /api/medico/avisos` com `x-area-medica-token: invalido` e `POST /api/assistants/comprador/inbound` sem assinatura devem retornar `401` quando configurados.
2. Configure dois médicos fictícios com o mesmo conjunto de permissões. Coloque somente o UUID do primeiro em `AREA_MEDICA_AUTOMACOES_PILOTOS`. Confira também que a lista vazia bloqueia os dois. No cadastro, teste CNPJ e nome duplicados, reutilização do contador e e-mails do hospital, competência de demonstrativo, vencimento, prazos, intervalos, limites e permissões por hospital.
3. Use os três arquivos em `tests/fixtures/medico` e as notas e extratos do pacote fictício da auditoria. Importe o XLSX. Receba o PDF de novembro e o complementar. Compare o total de R$ 10.000, os R$ 7.000 autorizados em novembro e os R$ 3.000 inicialmente pendentes. Repita o mesmo anexo. Confira que o não piloto pode ler a entrada e anexos sob demanda, sem cadastro automático.
4. Teste a entrega direta ao alias médico e a entrega à conta pessoal com encaminhamento por regra. Use contas controladas, registre `to`, `received_for` e os resultados SPF/DKIM/DMARC retornados pelo Resend. Encaminhado com SPF divergente, DKIM e DMARC aprovados e remetente autorizado pode seguir. DKIM quebrado, DMARC diferente de `pass` ou identidade reescrita sem autorização deixa a entrada em revisão. Confirme também que um alias normal do Comprador mantém seu fluxo.
5. Ligue faturamento apenas no ambiente de captura e autorize o pedido no hospital fictício. Recrie `web` com `dc up -d --no-build --force-recreate --wait web`. Saia da sessão e espere o timer. O pedido deve ir uma vez à caixa de captura, com Reply-To do médico e referência `[2B-…]`. O contador e o hospital usam exclusivamente e-mail. Confira resposta autenticada e correlacionada do contador para a nota e do hospital para suspender cobrança.
6. Em pedidos separados, valide PDF e XML. O PDF deve apresentar os dados extraídos e exigir revisão e encaminhamento pelo médico. Teste o XML autorizado e a rejeição por hash, situação, cadastro ou valor divergente. A validação externa exige XML original emitido em fonte autorizada no ambiente fiscal de homologação. O teste simulado comprova o contrato da aplicação. Sem configuração fiscal, a leitura de PDF, pedidos, lembretes e conciliação continuam.
7. Ligue cobrança apenas com Mailpit. Teste saldo vencido sem cobertura e, depois, com cobertura válida até a véspera. Verifique R$ 7.000, aloque R$ 2.000 e confirme que a próxima cobrança elegível usa R$ 5.000. Quite e confirme saldo zero e ausência de novas cobranças. Teste crédito sem alocação, extrato repetido, pagamento de mesmo valor em notas diferentes, e prazo e limite de reenvio. Registre as ações e os estados da fila no histórico.
8. Teste mudanças de saldo e contestação concorrentes com a preparação. A reserva antiga perde validade e a cobrança retorna para recálculo ou é cancelada. Depois da autorização final do Postgres, o SMTP pode estar em andamento. Existe um intervalo residual durante a comunicação com o provedor. Aceite SMTP é definitivo para a aplicação. Resultados ambíguos ficam para revisão e não são reenviados automaticamente.

Para repetir a rodada interna pelo endpoint, derive o token do container sem imprimi-lo. Confira `automacoes.falhas=0` e o histórico. Depois valide o timer em outra rodada sem usar o endpoint.

```bash
BASE=https://hml-medico.2bsupply.ia.br
dc exec -T web node -e 'process.stdout.write(require("crypto").createHash("sha256").update(process.env.APP_SECRET + ":area-medica:avisos").digest("hex").slice(0,40))' \
  | { token="$(cat)"; test "${#token}" -eq 40; printf 'header = "x-area-medica-token: %s"\n' "$token"; } \
  | curl -fsS --config - -X POST "$BASE/api/medico/avisos"
```

### Rollback

```bash
dc stop web
"${EDITOR:-vi}" .env.hml
# Esvazie AREA_MEDICA_AUTOMACOES_PILOTOS e desligue as flags de faturamento e cobrança.
# Se houver imagem anterior compatível com os registros atuais:
HML_IMAGE_TAG=rollback dc up -d --no-build --force-recreate --wait web
dc ps
dc logs --tail=150 web
```

Preserve alocações, fila, originais e logs. Compare o que foi aceito pelo SMTP antes de reabrir qualquer rodada. Se a imagem anterior ignora o financeiro novo ou se precisa recuperar o schema anterior, mantenha o serviço parado e restaure o backup de homologação em projeto separado, incluindo objetos e Auth. No primeiro deploy, se não existe imagem anterior, mantenha a aplicação parada enquanto a falha é analisada.

## Solicitações e lembretes ao contador com escopo documental

| Variável | Efeito |
| --- | --- |
| `AREA_MEDICA_PEDIDOS_NOTA_AUTO` | Habilita a solicitação ao contador para demonstrativos conciliados elegíveis. |
| `AREA_MEDICA_LEMBRETES_CONTADOR_AUTO` | Habilita lembretes para pedidos aceitos pelo SMTP, com data e destinatário conhecidos. A conta e o hospital também precisam autorizar o fluxo. |
| `AREA_MEDICA_RECEBER_NOTA_CONTADOR` | Com escopo `demonstrativos`, correlaciona notas de um contador autenticado a pedidos ou lembretes aceitos para o mesmo destinatário. É obrigatória para os dois envios nesse escopo. Mantém o original em conferência e suspende lembretes enquanto a resposta estiver pendente. |
| `AREA_MEDICA_CONTADOR_A_PARTIR_DE` | Data de corte UTC no formato `AAAA-MM-DDTHH:mm:ssZ`. Com escopo `demonstrativos`, ausência de data válida bloqueia pedidos e lembretes. O sistema usa a data de recebimento da autorização original, de modo que processar um e-mail antigo não o torna elegível. |
| `AREA_MEDICA_FATURAMENTO_AUTO` | Não é requisito desses dois envios. Mantenha em `false` neste piloto, com encaminhamentos fiscais e manuais, cobranças, BTG e avisos também desligados. |

Na liberação futura:

1. Confirme em produção uma autorização hospitalar real, a identidade do hospital, o valor autorizado e todos os vínculos. Confirme razão social e CNPJ do hospital e do prestador, a autorização por hospital e o endereço cadastrado do contador.
2. Confirme que o agendador e o piloto documental contêm apenas a conta aprovada. Registre a data de corte e audite a fila e o histórico anteriores a ela. Mantenha solicitações antigas e resultados SMTP incertos fora de qualquer reenvio automático.
3. Faça backup verificável dos dados médicos e do Storage. Guarde o Compose, o ambiente e o ID da imagem anterior em armazenamento protegido antes de publicar. Verifique a configuração efetiva antes de habilitar o transporte.
4. Libere a correlação das notas e as duas flags de envio somente na janela aprovada. Confirme o primeiro aceite no histórico e acompanhe a próxima rodada. O primeiro lembrete usa o dia do aceite SMTP em Brasília e o prazo do hospital, com padrão de 3 dias. O intervalo padrão seguinte é de 7 dias e o limite padrão é de 2 lembretes.
5. Para reverter, restaure o Compose e a imagem preservados, com as flags de pedidos e lembretes em `false`. Recrie somente a aplicação e verifique HTTPS, agendador e fila. Preserve os originais e o histórico. Confirme o estado no provedor antes de reenviar uma mensagem com resultado incerto.
