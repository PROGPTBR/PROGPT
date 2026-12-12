# Atualização incremental da 2BSUPPLY

Para a publicação consolidada a partir de `7639fad`, use o [roteiro das etapas 3 a 5](etapa-cobrancas.md).

Para a produção que já roda `d4717b42`, siga a [etapa de pagamentos](etapa-pagamentos.md). A [etapa Agenda](etapa-agenda.md) e a [etapa fiscal](etapa-fiscal.md) documentam as atualizações anteriores. Os comandos-base deste arquivo descrevem o ambiente, backup e retorno.

**Origem** `e2c8d75bf9699b31d5652d3103ebd0e6c965776e`  
**Candidato** `6d2561a98eea89407c96a428d80775f05e8dc1cd`  
**Produção** `2bsupply.ia.br`, Supabase `yxpxibmqdazyhpyohwqa`, serviço Compose `app`, container `2bsupply-ia-app-1`.

## Escopo auditado

A origem é ancestral do candidato. Há seis commits novos e zero exclusivos da origem.

| Mudança | Verificação |
|---|---|
| Processamento de originais, conciliação, onboarding e cadastros médicos | Novo endpoint autenticado de reprocessamento de originais. Confirmação de documentos também no servidor. Validar com sessão médica somente após autorização. |
| Inter e CSS global | Fonte estática incluída no standalone. Verificar carregamento e navegação também em login, planos e atualizações. |
| Validador de CNPJ | Alteração compartilhada com cadastro geral e fornecedores. Exercitar documentos formatados válidos e inválidos sem concluir cadastros reais. |
| CNPJ alfanumérico em hospitais | Altera somente o CHECK de formato. Mantém IDs, RLS, grants, índice único e trigger. O aplicativo checa os dígitos. Nenhum cadastro existente é regravado. |
| Horário de solicitação de nota | Substitui uma função na mesma assinatura e mantém ACL, proprietário e lock. Sem preenchimento retroativo. A aplicação candidata também revê emissão e contestação antes de enviar lembretes reservados. |
| Operação | Dockerfile e versões das dependências são iguais nos dois SHAs. As rotas de webhooks de Resend e Asaas não foram alteradas. Conexões, segredos e destinos permanecem configurados pelo Compose e pelo `.env` reais. |

Confira os arquivos localmente com `git diff --name-status e2c8d75bf9699b31d5652d3103ebd0e6c965776e 6d2561a98eea89407c96a428d80775f05e8dc1cd`. Este pacote é externo ao contexto de build. O build usa o conteúdo versionado no SHA candidato, sem importar arquivos locais, imagens ou variáveis de homologação.

## 1. Preparação na janela autorizada

Transfira somente o diretório do pacote. Ele não faz parte do SHA candidato. No PowerShell local, a partir do checkout:

```powershell
$Vps = Read-Host 'Host SSH ou alias da VPS existente'
scp -r .\ops\producao-medico "root@${Vps}:/root/2bsupply-area-medica-release/"
```

Na VPS use Bash e as ferramentas já presentes, incluindo Docker Compose **5.8.0**, Git, Python 3, curl e utilitários do sistema. O checkout `/docker/2bsupply-medico-hml` fornece somente os objetos Git pelo SHA exato. Produção usa exclusivamente `/docker/2bsupply-ia/.env` e `/docker/2bsupply-ia/docker-compose.yml`. Os clientes `psql`, `pg_dump` e `pg_restore` rodam em `postgres:17`. O rclone usa a imagem pelo digest anterior. Nenhum cliente é instalado no host.

O pacote fixa o Session Pooler `aws-1-us-west-2.pooler.supabase.com`, a CA `/root/2bsupply-area-medica-release/prod-ca-2021.crt` e `sslmode=verify-full`. O remote `2bs-prod-storage` entra por mount somente leitura a partir da configuração anterior em `/mnt/2bsupply-backup/rclone-config/rclone.conf`. O script confirma as credenciais listando os objetos de cada bucket de produção com a região `us-west-2`. [Autenticação S3 do Supabase](https://supabase.com/docs/guides/storage/s3/authentication)

```bash
set -euo pipefail
umask 077
OPS=/root/2bsupply-area-medica-release/producao-medico
source "$OPS/volume.sh"
confirmar_volume
findmnt --mountpoint "$BACKUP_ROOT"
test "$(git -C /docker/2bsupply-medico-hml rev-parse HEAD)" = 6d2561a98eea89407c96a428d80775f05e8dc1cd
docker image inspect postgres:17 >/dev/null
RCLONE_IMAGE=rclone/rclone@sha256:7cbeec24a44f206067597c0368be4de90ae19a64d5113c7d1938bd737a81e466
docker image inspect "$RCLONE_IMAGE" >/dev/null
RUN="$(mktemp -d "$BACKUP_ROOT/medico-release-$(date -u +%Y%m%dT%H%M%SZ).XXXXXX")"
confirmar_run "$RUN"
printf 'Diretório operacional e de backup: %s\n' "$RUN"
(
  set +x
  read -r -s -p 'Senha do Postgres de produção: ' SENHA_BANCO
  printf '\n' >&2
  test -n "$SENHA_BANCO"
  SENHA_BANCO=${SENHA_BANCO//\\/\\\\}
  SENHA_BANCO=${SENHA_BANCO//:/\\:}
  printf 'aws-1-us-west-2.pooler.supabase.com:5432:postgres:postgres.yxpxibmqdazyhpyohwqa:%s\n' "$SENHA_BANCO" > "$RUN/.pgpass"
)
test "$(stat -c '%a' "$RUN/.pgpass")" = 600
bash "$OPS/operar.sh" conferir "$RUN"
bash "$OPS/disponibilidade.sh" antes "$RUN" | tee "$RUN/smoke-antes.txt"
```

Se o digest rclone ainda não estiver no cache da VPS, disponibilize exatamente essa imagem antes da janela com `docker pull "$RCLONE_IMAGE"`, após autorização. O pacote em si usa `--pull never`. Uma falha de listagem S3 indica que a configuração anterior precisa ser revisada. Consulte `$RUN/storage.log` em terminal protegido. 

O smoke exige `200` em `/medicos` e aceita `200` ou redirecionamento em `/area-medica`. Para as oito rotas cobertas pelo flag Nginx, usa GET sem sessão e exige bloqueio HTTP 403 ou 503. Para as duas rotas do Resend e as duas do Asaas, exige rejeição das chamadas sem assinatura ou token antes de processar eventos. O `/api/health` consulta provedores e pode retornar 503 se um provedor opcional falhar. O script exige Supabase saudável. Compare as verificações antes e depois.

## 2. Backup e construção sem troca do serviço

```bash
bash "$OPS/operar.sh" backup "$RUN"
bash "$OPS/operar.sh" construir "$RUN"
```

Conclua `conferir`, `backup` e `construir` **com o container atual ativo, antes da janela de indisponibilidade**. A checagem de espaço soma tamanho do banco, bytes dos buckets, estimativa do tar da imagem anterior e tamanho do contexto Git, com margem de 25% e 1 GiB. No filesystem do Docker, exige reserva inicial de 15 GiB para build, ajustável por `BUILD_MIN_BYTES` após avaliação do operador. Se o Docker e o backup dividirem o mesmo filesystem, as reservas são somadas. O pré-teste verifica folga e dependências. A construção e a validação do standalone comprovam que a imagem está pronta para a troca.

O backup grava `.env`, Compose, conteúdo do flag, ID e tar da imagem atual, dump custom de `public`, `auth`, `storage` e `medico_interno`, mais os bytes de todos os buckets identificados. O TOC deve conter dados de `auth.users`, `storage.objects` e `medico_documentos`. O script lê a totalidade do dump, verifica os objetos pela S3 com download e gera SHA-256. O dump cobre metadados de Storage e contas do Auth. Backups Postgres e PITR não cobrem bytes dos buckets nem substituem o inventário de configurações gerenciadas, extensões, papéis personalizados, políticas do Auth e chaves. [Backups do Supabase](https://supabase.com/docs/guides/platform/backups)

Antes de migrar, confira o ponto de recuperação no painel, o espaço, a cópia protegida e o inventário do Auth/Storage. Se houver upload, exclusão ou alteração entre os snapshots Postgres e Storage, reconcilie os objetos da janela ou obtenha nova captura coordenada. Não trate os dois backups como snapshot atômico. Mantenha o serviço atual ativo durante a construção. Uma interrupção de backup exige um novo `RUN`, preservando os arquivos já produzidos para investigação.

```bash
(cd "$RUN" && sha256sum --quiet --check backup.sha256)
if test -s "$RUN/storage.sha256"; then (cd "$RUN" && sha256sum --quiet --check storage.sha256); fi
docker run --rm --pull never --network none --user "$(id -u):$(id -g)" \
  --mount "type=bind,src=$RUN,dst=/backup,readonly" postgres:17 pg_restore --list /backup/banco.dump >/dev/null
```

O build extrai `git archive` do SHA, usa exclusivamente os três argumentos públicos declarados no Dockerfile e verifica o standalone e o WOFF2. A imagem nova é etiquetada `2bsupply-ia-app:6d2561a98eea89407c96a428d80775f05e8dc1cd`, com label OCI de revisão. Segredos de Resend, SMTP, OpenAI, Supabase, Turnstile, Asaas, APP_SECRET e outros continuam em runtime. O pacote prepara também o Compose de retorno antes de qualquer troca.

## 3. Banco e troca

```bash
bash "$OPS/operar.sh" migrar "$RUN"
bash "$OPS/operar.sh" trocar "$RUN"
bash "$OPS/disponibilidade.sh" candidato "$RUN" | tee "$RUN/smoke-candidato.txt"
cd /docker/2bsupply-ia
docker compose --project-name 2bsupply-ia --env-file .env -f docker-compose.yml ps app
docker compose --project-name 2bsupply-ia --env-file .env -f docker-compose.yml logs --since 10m --tail 100 app
```

Leia os logs somente no terminal protegido e registre estados e códigos, sem copiar mensagens, payloads ou segredos. A transação executa exclusivamente as migrations de CNPJ e horário pendentes, retiradas do Git e verificadas por checksum. No container `postgres:17`, o pacote está em `/ops` somente leitura e o volume privado da execução está em `/backup`. Assim, `/ops/migrar.sql` resolve seu `\ir verificar.sql` em `/ops`, as incrementais ficam em `/backup/sql` e o dump em `/backup/banco.dump`. Se as duas já estiverem aplicadas, nada é reaplicado. Antes e depois, verifica pré-requisitos, formato, ACLs, RLS, grants, índice, trigger, privacidade de buckets e integridade de linhas de hospitais e outbox e da ACL da RPC alterada. Timeout ou divergência aborta a transação. Schema intermediário desconhecido ou ausência de migrations anteriores exige revisão separada.

Após a troca, o `docker-compose.yml` efetivo usa a imagem por SHA com `pull_policy: never` e sem `build` no serviço `app`. O script compara os dois modelos efetivos, admitindo somente as alterações de imagem, build, pull e flags médicas. A substituição é atômica no filesystem. A imagem é recriada sem reexecutar os demais serviços. Preserve este arquivo em futuras operações da Hostinger e desative qualquer rotina externa que o regenere a partir de `deploy-hostinger`. Uma interface de gestão que sobrescreva o YAML pode anular a fixação. Compare portas, volumes, comportamento do login e telas Comprador, Proc2Pay, assinaturas e atualizações com uma conta de teste autorizada, sem confirmar ações pagas ou disparos. `/area-medica` e `/medicos` devem permanecer protegidos pelo Nginx.

Flags iniciais efetivas `false`: `AREA_MEDICA_AUTOMACOES`, `AREA_MEDICA_DOCUMENTOS_AUTO`, `AREA_MEDICA_FATURAMENTO_AUTO`, `AREA_MEDICA_COBRANCA_AUTO`, `AREA_MEDICA_BTG` e `AREA_MEDICA_AVISOS`. As duas listas de pilotos ficam vazias. O inbound Resend ainda pode receber e persistir entradas. A rotina geral de retenção, limpeza e recuperação de resets é anterior ao gate do agendamento e continua com o comportamento existente. Essas flags também não substituem as permissões de ações manuais, por isso mantenha o bloqueio do Nginx.

## 4. Reconciliação após a troca ou rollback

```bash
INICIO="$(cat "$RUN/janela-inicio.utc")"
FIM="$(date -u +%FT%TZ)"
bash "$OPS/operar.sh" webhooks "$RUN" "$INICIO" "$FIM" > "$RUN/webhooks-reconciliacao.txt"
```

Antes da troca, registre pendências nos painéis do Resend e Asaas. Depois, compare eventos desde pouco antes de `INICIO` até a normalização das filas, incluindo tentativas anteriores e entregas tardias. O relatório lista IDs técnicos, horários, resultados de processamento e referências de entrada. Não contém conteúdo de e-mails nem payload de cobrança.

- **Resend.** Compare IDs recebidos, falhas e retentativas do painel com `origem_id` médico, `comprador_quotes.inbound_email_id` ou `proc2pay_processes.context.inbound_email_id`. Um 200 pode ser deduplicação ou descarte esperado. Confira o efeito antes de aprovar. Depois de recuperar o endpoint, use o replay oficial apenas para eventos ausentes ou falhos e confira o identificador original. Preserve conteúdo e anexos na origem. Se o provedor já não fornecer o original, trate na caixa de entrada com o responsável. [Retries e replays do Resend](https://resend.com/docs/webhooks/retries-and-replays)
- **Asaas.** Compare IDs, `processed_at`, indicador de erro e o estado efetivo de assinatura/pagamento. Use a fila/reenvio do painel quando necessário, após confirmar a saúde e a ordem. Não gere eventos novos para compensar falhas. Se o painel indicar fila interrompida, reative após corrigir a causa. [Fila pausada do Asaas](https://docs.asaas.com/docs/fila-pausada)
- **Evolution.** Se o webhook estava ativo, verifique a janela por identificador da integração e preserve o APP_SECRET. Use somente recuperação suportada pelo provedor e aprovada pelo operador. BTG permanece desligado.

Só encerre a janela quando divergências, 5xx e entregas sem efeito esperado estiverem reconciliados ou registrados para tratamento. Refaça o relatório com `FIM` novo após retentativas. As rotas públicas compartilhadas permanecem disponíveis fora da breve recriação do único container.

## 5. Retorno da aplicação e recuperação de dados

Se houver falha no health, autenticação, arquivos estáticos, roteamento de webhooks ou funções gerais sem recuperação breve, mantenha o bloqueio médico e execute:

```bash
bash "$OPS/operar.sh" rollback "$RUN"
bash "$OPS/disponibilidade.sh" rollback "$RUN" | tee "$RUN/smoke-rollback.txt"
docker inspect --format '{{.Image}}' 2bsupply-ia-app-1
cat "$RUN/imagem-anterior.id"
```

Se a imagem anterior tiver sido removida localmente, verifique o manifesto, faça `docker image load -i "$RUN/imagem-anterior.tar"` e repita o rollback. O Compose persistente passa a apontar para a tag de recuperação, com as flags desligadas e o build remoto ausente. Mantenha as migrations. O CHECK ampliado é compatível com os registros numéricos antigos. Quando já houver CNPJ alfanumérico no cadastro, preserve o bloqueio até voltar a um app que o aceite. A função nova mantém contrato e privilégios e só acrescenta o horário. Reverter o banco perderia entradas, transações ou arquivos posteriores ao backup.

Restauração de dados é uma operação separada para perda confirmada. Ensaie primeiro em ambiente isolado e autorizado, com versões e extensões equivalentes, Auth/Storage provisionados, SMTP e webhooks desligados. Use a lista do dump para selecionar DDL da aplicação e dados das tabelas gerenciadas de Auth e Storage conforme a versão. Restaure os objetos no prefixo e bucket originais por S3, confira metadados e hashes, teste login e download e avalie gravações posteriores ao ponto de recuperação antes de promover qualquer restauração. Mantenha os arquivos privados e a cópia de dados fora de ambientes de desenvolvimento comuns. [Restauração de projetos Supabase](https://supabase.com/docs/guides/platform/backups)

## 6. Liberação posterior de documentos para um único piloto

Somente após aprovação independente, confira o UUID da conta médica a partir do cadastro existente. A conta deve ter acesso médico, opt-in de documentos e automação ativa. A pré-checagem mostra o backlog que pode voltar a ser processado. Nenhuma fila é preenchida retroativamente por este roteiro. Revise o backlog e a configuração do hospital antes de autorizar. Preserve o bloqueio até que a autorização de acesso público ou restrito seja tratada pelo operador do Nginx.

```bash
PILOTO=2a81defc-63a7-4dd1-bd03-8024975d6bcc
bash "$OPS/operar.sh" conferir-piloto "$RUN" "$PILOTO"
# Somente após revisar o backlog e obter autorização específica.
APROVAR_PILOTO_DOCUMENTOS="$PILOTO" bash "$OPS/operar.sh" piloto "$RUN" "$PILOTO"
# Para interromper o piloto, mantendo a imagem nova.
bash "$OPS/operar.sh" pausar-piloto "$RUN"
```

O modo piloto sobe somente `AREA_MEDICA_AUTOMACOES` e `AREA_MEDICA_DOCUMENTOS_AUTO`. As duas allowlists recebem exclusivamente esse UUID. Faturamento, cobrança, BTG e avisos continuam desligados. Verifique a primeira rodada e os originais já presentes no ambiente aprovado. As configurações já gravadas pelo médico são preservadas. Se ocorrer processamento indevido, pause o piloto e preserve entradas, vínculos e histórico para investigação.

Ao encerrar as etapas que consultam o banco, confirme o volume com `confirmar_run "$RUN"` e remova somente a credencial temporária com `rm -f -- "$RUN/.pgpass"`. Se o piloto for liberado em outra janela, recrie o `.pgpass` no mesmo `RUN` com o bloco da etapa 1. Os backups e manifestos permanecem no volume criptografado.
