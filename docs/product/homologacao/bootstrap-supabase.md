# Bootstrap do Supabase vazio da Área Médica

Este procedimento inicializa o projeto Supabase separado `2bsupply-medico-hml` para `hml-medico.2bsupply.ia.br`. Execute somente na branch `homologacao-area-medica`. Use a conexão do projeto de homologação, com Auth, Storage e Data API habilitados. Mantenha `public` na lista de schemas da Data API e deixe a exposição automática de novas tabelas desativada. Os schemas privados ficam fora da lista.

## Auditoria do histórico

| Arquivos | Dependência e decisão |
|---|---|
| `0000–0026` | Fundações, busca vetorial e textual, Auth, sessões, templates, telemetria e hardening. `0000` precisa de `vector` e `pg_trgm`. `0002` falha se o `vector` já estiver em `extensions`. O gerador ajusta os dois `search_path` somente no SQL emitido. `0003/0005` precisam de `auth.users`. `0026` restringe a view administrativa e remove as tabelas de conversas descontinuadas. |
| `0027–0042` | Billing, aceites, ingestão por e-mail e Proc2Pay. Os dois arquivos `00000000000032_*` têm efeitos distintos: tipo de assistente e tabela de buscas. Os dois `00000000000036_*` também: tabelas da caixa do Comprador e tipo de assistente para pesquisa de preços. O Comprador de `0037/0038/0049` precisa das tabelas de `0036`. |
| `0043–0065` | Perfis, fornecedores, cockpit/plataforma, contratos, compras e atualizações. `0048` recupera alterações históricas de perfis e planos feitas fora da cadeia. A view administrativa ganha novas colunas no fim em `0051` e `0053`. `0056` cria os campos de quantidade e e-mails na assinatura. `0057` cria a tabela de licenças e a RPC de acesso. Ambos seguem na ordem original. `0063` cria o bucket privado de recebimento. |
| `0066–0079`, `20261203202758`, `20261204164507`, `20261207002142` | Fundação médica, recebimento, geração de documentos, agendador, reinicialização e importação. Dependem de `profiles`, `auth.users`, `storage.buckets`, `storage.objects` e papéis do Supabase. Originais e backups médicos são privados. |
| `20261207192440` a `20261207203656` | Seis arquivos, na ordem financeiro, hospital, outbox, fluxo de e-mail, reserva do agendador e proteção de despacho. O fluxo de e-mail altera constraints criadas pela outbox. A proteção de despacho usa a outbox ampliada e substitui a rotina de reserva. Todos foram aplicados na cadeia integral local. |
| `20261208194303` | Amplia a constraint de formato do CNPJ de hospitais para aceitar o formato alfanumérico. Mantém o valor em branco e os valores numéricos existentes. |
| `20261209120000` | Registra o horário do aceite SMTP na confirmação de novos pedidos de nota. Preserva os registros anteriores. |

Os 91 arquivos históricos têm 89 versões numéricas distintas. O total executado inclui as incrementais auditadas no gerador. Não use `supabase db push` com essa pasta para inicializar o banco vazio. O controle nativo usa a versão numérica como identidade. No dry-run local da CLI 3.5.0, o plano listou ambos os pares e omitiu `00000000000000_init.sql`. O bootstrap usa a ordem alfabética pelo **nome completo**, sem renomear arquivos históricos. `bootstrap_area_medica.arquivos` guarda a ordem e os SHA-256 do texto-fonte e do texto aplicado em UTF-8 com quebra de linha LF. As migrations, o complemento de permissões e as verificações são registrados nessa tabela privada. `supabase_migrations.schema_migrations` fica intacta.

O gerador atual registra em `bootstrap_area_medica.plano` a ordem, o nome e os dois SHA-256 das migrations auditadas e do complemento de permissões. O verificador compara esse plano com o histórico dentro da transação. Ausência, sobra ou divergência aborta o lote e indica o arquivo afetado. A adição de uma migration auditada exige atualizar sua entrada no gerador. A verificação SQL acompanha o plano gerado. Em bancos inicializados por versões anteriores, a execução avulsa informa a ausência do plano e confere as invariantes de esquema e segurança.

O teste anterior da Área Médica usava um Supabase Docker descartável com uma **seleção** de migrations médicas, além do ensaio com PGlite. Os scripts `apply_migrations.py` e `apply-migration.cjs` fazem execução SQL direta, mas usam configurações de conexão locais que podem apontar para outro projeto e não fazem o controle de destino e permissões deste bootstrap. O gerador só lê arquivos e escreve SQL.

## Privilégios e Storage

- O complemento normaliza os privilégios das tabelas da aplicação e usa grants explícitos por perfil. Não depende do acesso automático da Data API. As tabelas públicas da aplicação mantêm RLS. Os grants seletivos de escrita destinam-se a `authenticated`, com políticas de proprietário ou de administração. O backend usa `service_role`. Para `anon`, o catálogo ativo de planos e as atualizações publicadas têm leitura limitada pelas próprias políticas.
- `profiles_with_email`, `medico_banco` e `medico_outbox` são restritos ao backend. As proteções de proveniência e de escrita de cirurgias/demonstrativos ficam em vigor. As RPCs médicas privilegiadas continuam exclusivas do backend. A rotina de busca e as RPCs administrativas ficam no backend. O ajuste de perfis limita a escrita pelo cliente a campos editáveis e protege a mudança de papel enquanto mantém a função de administração existente.
- Três buckets são criados pelas migrations: `recebimento-notas`, `medico-documentos` e `medico-backups`. O complemento também cria `ingest-uploads`, `spend-uploads` e `user-logos`, que antes dependiam de scripts separados. Os seis são privados. O limite histórico de 100 MiB em ingestão é reduzido a 50 MB para o plano Free. Permissões de ingestão dependem do papel de admin e da pasta do usuário. Gastos e logos exigem pasta do proprietário.
- As verificações incluem ACL, RLS, trigger de criação de perfil no Auth, trigger de cobrança, extensões e buckets. O smoke test usa dois usuários fictícios, login, PostgREST, uma RPC de busca, acesso por proprietário e Storage. Ele usa um endereço fixo em loopback e remove os registros e objetos de teste.

## Reproduzir localmente com Supabase CLI 3.5.0

Pré-requisitos: Node com dependências já instaladas, Docker, CLI `3.5.0`, Bash e `jq`. As portas padrão locais, em especial 54321 e 54322, devem estar disponíveis. Gere a configuração em diretório temporário. O repo não possui `config.toml` nem `config.jsonc` versionado. A CLI 3.5.0 cria `config.jsonc` e usa Postgres 17 por padrão. Não copie as 91 migrations para o projeto temporário. O gerador aplica a ordem explícita.

```bash
set -euo pipefail
test "$(git branch --show-current)" = homologacao-area-medica
test "$(supabase --version)" = 3.5.0
LOCAL_PARENT="$(mktemp -d)"
LOCAL_HML="$LOCAL_PARENT/2bsupply-hml-full"
mkdir -p "$LOCAL_HML"
supabase init --workdir "$LOCAL_HML"
supabase start --workdir "$LOCAL_HML" \
  --exclude realtime,imgproxy,studio,edge-runtime,logflare,vector,supavisor
LOCAL_DB="supabase_db_$(basename "$LOCAL_HML")"

docker exec -i "$LOCAL_DB" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 <<'SQL'
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated, service_role;
SQL

node scripts/gerar-bootstrap-area-medica.cjs > "$LOCAL_HML/bootstrap.sql"
docker exec -i "$LOCAL_DB" psql -X -U postgres -d postgres -v confirmar_bootstrap_hml=true -f - < "$LOCAL_HML/bootstrap.sql"
LOCAL_STATUS="$(supabase status -o json --workdir "$LOCAL_HML")"
test "$(jq -er '.API_URL' <<< "$LOCAL_STATUS")" = http://127.0.0.1:54321
export HML_TEST_ANON_KEY="$(jq -er '.ANON_KEY // .PUBLISHABLE_KEY' <<< "$LOCAL_STATUS")"
export MEDICO_TEST_LOCAL_SERVICE_ROLE="$(jq -er '.SERVICE_ROLE_KEY // .SECRET_KEY' <<< "$LOCAL_STATUS")"
node scripts/testar-bootstrap-area-medica.cjs
npm test -- tests/lib/medico tests/components/medico tests/api/email/inbound-routes.test.ts
unset LOCAL_STATUS HML_TEST_ANON_KEY MEDICO_TEST_LOCAL_SERVICE_ROLE
supabase stop --workdir "$LOCAL_HML"
```

## Inicializar o projeto hospedado após aprovação

Abra **Connect** no projeto `2bsupply-medico-hml` e copie o **Project Reference** e o hostname do **Session pooler**. A identidade usada será `postgres.<referência>` na porta 5432. A senha é a senha do banco desse projeto. O exemplo solicita a senha no prompt e usa TLS com verificação de hostname. Use o certificado raiz baixado em **Database Settings → SSL Configuration** para esse projeto.

```bash
set -euo pipefail
umask 077
test "$(git branch --show-current)" = homologacao-area-medica
git status --short --branch
git rev-parse HEAD
read -r -p 'Project Reference de 2bsupply-medico-hml: ' HML_REF
[[ "$HML_REF" =~ ^[a-z0-9]{20}$ ]]
read -r -p 'Hostname do Session pooler mostrado em Connect: ' HML_POOLER
[[ "$HML_POOLER" =~ ^[a-zA-Z0-9.-]+\.pooler\.supabase\.com$ ]]
read -r -p 'Caminho da CA confiável para o pooler: ' HML_CA
test -r "$HML_CA"

unset PGSERVICE PGPASSWORD PGOPTIONS PGHOSTADDR
export PGHOST="$HML_POOLER" PGPORT=5432 PGDATABASE=postgres
export PGUSER="postgres.$HML_REF" PGSSLMODE=verify-full PGSSLROOTCERT="$HML_CA"
psql -X -W -v ON_ERROR_STOP=1 -c \
  "select current_database(), current_user, current_setting('server_version'), to_regclass('public.profiles') as profiles;"

ARQUIVO_BOOTSTRAP="$(mktemp -t 2bsupply-hml-bootstrap.XXXXXX.sql)"
node scripts/gerar-bootstrap-area-medica.cjs > "$ARQUIVO_BOOTSTRAP"
sha256sum "$ARQUIVO_BOOTSTRAP"
read -r -p 'Confirme digitando novamente o Project Reference de homologação: ' CONFIRMADO
test "$CONFIRMADO" = "$HML_REF"
psql -X -W -v ON_ERROR_STOP=1 -v confirmar_bootstrap_hml=true -f "$ARQUIVO_BOOTSTRAP"
psql -X -W -v ON_ERROR_STOP=1 -f supabase/bootstrap-area-medica/verificar.sql
psql -X -W -v ON_ERROR_STOP=1 -c \
  "select ordem, nome from bootstrap_area_medica.arquivos where ordem >= 86 order by ordem;"
```

A consulta inicial deve mostrar `postgres` como banco e papel efetivo e a coluna `profiles` vazia. Se o pooler com a referência confirmada devolver outro resultado, interrompa. O SQL também se recusa a prosseguir diante de objetos existentes da aplicação, usuários do Auth, histórico nativo preenchido ou outro bootstrap em andamento.

Se houver erro antes de `COMMIT`, o PostgreSQL desfaz o lote automaticamente. Confirme que `public.profiles` e `bootstrap_area_medica.arquivos` continuam ausentes antes de corrigir a causa e repetir. Depois de um bootstrap bem-sucedido, execute apenas `verificar.sql` para conferência. Mantenha evolução incremental em um procedimento que use o registro desta homologação. Evite misturar o registro com `db push` ou `migration repair`. A regularização de versões duplicadas para uso da CLI em produção exigiria inventário independente e revisão de paridade, fora deste procedimento.

## Atualizar um banco de homologação inicializado com 91 migrations

Confirme a conexão de homologação pelos passos acima e consulte `pg_get_constraintdef(oid)` em `pg_constraint` para o nome `medico_hospitais_cnpj_check` e a tabela `public.medico_hospitais`. Se a constraint ainda aceitar somente dígitos, aplique somente a migration incremental, em transação, antes de disponibilizar o cadastro alfanumérico. Registre o SHA do arquivo no registro operacional da homologação. Se a constraint já aceitar a base alfanumérica, a migration já está refletida no schema.

```bash
psql -X -W --single-transaction -v ON_ERROR_STOP=1 \
  -f supabase/migrations/20261208194303_area_medica_cnpj_alfanumerico.sql
```

Para homologar com dados fictícios, use `99.123.456/0000-25` (numérico válido), `QA.TES.TAB/0000-84` (alfanumérico válido), `00.000.000/0000-00` (inválido) e o campo em branco. Os dois exemplos válidos usam ordem de estabelecimento `0000` e servem para conferir o algoritmo de dígitos, sem consultar cadastros fiscais.
