#!/usr/bin/env bash
set -euo pipefail
umask 077

OPS="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "$OPS/volume.sh"
PROD=/docker/2bsupply-ia
GIT_SOURCE=${MEDICO_GIT_SOURCE:-/docker/2bsupply-medico-hml}
BASE=e2c8d75bf9699b31d5652d3103ebd0e6c965776e
SHA=6d2561a98eea89407c96a428d80775f05e8dc1cd
REF=yxpxibmqdazyhpyohwqa
POOLER=aws-1-us-west-2.pooler.supabase.com
CA=/root/2bsupply-area-medica-release/prod-ca-2021.crt
PG_IMAGE=postgres:17
RCLONE_IMAGE=rclone/rclone@sha256:7cbeec24a44f206067597c0368be4de90ae19a64d5113c7d1938bd737a81e466
RCLONE_CONF="$BACKUP_ROOT/rclone-config/rclone.conf"
S3_REMOTE=2bs-prod-storage
PILOT_APPROVED=2a81defc-63a7-4dd1-bd03-8024975d6bcc
APP=2bsupply-ia-app-1
OLD=2bsupply-ia-app:e2c8d75bf969
NEW="2bsupply-ia-app:$SHA"
BLOCK=/etc/nginx/2bsupply-medico-bloqueio.flag
COMPOSE=docker-compose.yml
CNPJ=20261208194303_area_medica_cnpj_alfanumerico.sql
PEDIDO=20261209120000_area_medica_timestamp_pedido.sql
EVIDENCIA=20261209183000_area_medica_evidencia_fiscal.sql
AGENDA=20261209183001_area_medica_agenda_cirurgias.sql
BASE_AGENDA=18cdc2b67322eeedd9a2cefbabf546d91b4c15a1
BASE_PAGAMENTOS=d4717b42b2a725c04a25e71025e9edcc7831588b
BASE_CONTADOR=7639fadcf590d9e6b962773fd9c3ffd1e51ceabd
COBRANCAS=20261212165340_area_medica_cobrancas_conferidas.sql
PAGAMENTOS=20261209235711_area_medica_pagamentos_e_revisao_agenda.sql
DEMONSTRATIVOS=20261210134834_area_medica_automacao_demonstrativos.sql
EDICAO=20261210175903_area_medica_edicao_cirurgias.sql
EXPERIENCIA=${MEDICO_RELEASE_EXPERIENCIA:-0}
SEM_SQL=${MEDICO_RELEASE_SEM_SQL:-0}
DUMP_SCHEMAS=(--schema=public --schema=auth --schema=storage --schema=medico_interno)

fail() { printf '%s\n' "$*" >&2; exit 1; }
dc() { docker compose --project-name 2bsupply-ia --project-directory "$PROD" --env-file "$PROD/.env" -f "$1" "${@:2}"; }
pg_client() {
  confirmar_run "$RUN"
  docker run --rm --pull never --user "$(id -u):$(id -g)" \
    --mount "type=bind,src=$OPS,dst=/ops,readonly" \
    --mount "type=bind,src=$RUN,dst=/backup" \
    --mount "type=bind,src=$CA,dst=/tls/ca.crt,readonly" \
    -e "PGHOST=$POOLER" -e "PGUSER=postgres.$REF" -e PGPORT=5432 -e PGDATABASE=postgres \
    -e PGSSLMODE=verify-full -e PGSSLROOTCERT=/tls/ca.crt -e PGCONNECT_TIMEOUT=8 -e PGPASSFILE=/backup/.pgpass \
    "$PG_IMAGE" "$@"
}
psql_prod() { pg_client psql -X -w -v ON_ERROR_STOP=1 "$@"; }
rclone_prod() {
  confirmar_run "$RUN"
  docker run --rm --pull never --user "$(id -u):$(id -g)" \
    --mount "type=bind,src=$RCLONE_CONF,dst=/config/production.conf,readonly" \
    --mount "type=bind,src=$RUN,dst=/backup" "$RCLONE_IMAGE" "$@" \
    --config /config/production.conf --s3-endpoint "https://$REF.storage.supabase.co/storage/v1/s3" \
    --s3-region us-west-2 --s3-no-check-bucket --log-file /backup/storage.log --log-level ERROR
}
image_id() { docker image inspect --format '{{.Id}}' "$1"; }
running_id() { docker inspect --format '{{.Image}}' "$APP"; }
check_block() { test -f "$BLOCK" || fail "Bloqueio médico ausente. Interrompa."; }

if [[ "$SEM_SQL" == 1 ]]; then
  BASE=85abce01e9496c37d0d183b26d3281925c4dabfc
  SHA=ad7ba74bbf9c9d0a7c8a3121aeac4ad680d4472e
  [[ "${MEDICO_RELEASE_SHA:-$SHA}" == "$SHA" && "${MEDICO_RELEASE_BASE:-$BASE}" == "$BASE" && "$EXPERIENCIA" == 0 ]] ||
    fail 'Base, candidato ou modo diferentes da publicação sem SQL autorizada.'
  export MEDICO_RELEASE_SHA=$SHA
  OLD="2bsupply-ia-app:$BASE"
  NEW="2bsupply-ia-app:$SHA"
elif [[ -n ${MEDICO_RELEASE_SHA:-} ]]; then
  BASE=${MEDICO_RELEASE_BASE:-$SHA}
  [[ "$BASE" == "$SHA" || "$BASE" == "$BASE_AGENDA" || "$BASE" == "$BASE_PAGAMENTOS" || "$BASE" == "$BASE_CONTADOR" ]] || fail 'Base de produção não reconhecida.'
  [[ "$MEDICO_RELEASE_SHA" =~ ^[0-9a-f]{40}$ && "$MEDICO_RELEASE_SHA" != "$BASE" ]] || fail 'Identifique o novo commit exato.'
  SHA=$MEDICO_RELEASE_SHA
  OLD="${MEDICO_IMAGEM_BASE:-2bsupply-ia-app:$BASE}"
  NEW="2bsupply-ia-app:$SHA"
fi

if [[ "$EXPERIENCIA" == 1 ]]; then
  [[ -n ${MEDICO_RELEASE_SHA:-} && "$BASE" == "$BASE_PAGAMENTOS" ]] || fail 'A experiência exige a base e o SHA exatos da publicação.'
fi

check_live() {
  check_block
  local servico
  servico="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}:{{index .Config.Labels "com.docker.compose.service"}}' "$APP")"
  [[ "$servico" == 2bsupply-ia:app ]] || fail 'Container fora do projeto Compose esperado.'
}

db() {
  [[ -f "$CA" && -r "$CA" ]] || fail 'CA de produção ausente ou ilegível.'
  local pgpass="$RUN/.pgpass"
  [[ -f "$pgpass" && ! -L "$pgpass" && "$(stat -c '%a' "$pgpass")" == 600 && -O "$pgpass" ]] || fail 'Crie .pgpass no RUN com modo 600.'
  awk -F: -v host="$POOLER" -v user="postgres.$REF" '
    /^[[:space:]]*(#|$)/ { next }
    $1 != host || $2 != "5432" || $3 != "postgres" || $4 != user { exit 1 }
    { count++ } END { if (count != 1) exit 1 }
  ' "$pgpass" || fail 'PGPASSFILE precisa ter uma entrada específica para produção.'
  [[ "$(psql_prod -Atc "select current_database() || ':' || current_user")" == postgres:postgres ]] || fail 'Identidade efetiva do banco inesperada.'
}

source_ref() {
  [[ "$(git -C "$GIT_SOURCE" rev-parse HEAD)" == "$SHA" ]] || fail 'HEAD da fonte Git diferente do candidato.'
  git -C "$GIT_SOURCE" merge-base --is-ancestor "$BASE" "$SHA"
  if [[ "$SEM_SQL" == 1 ]]; then
    git -C "$GIT_SOURCE" diff --quiet "$BASE" "$SHA" -- supabase/migrations ||
      fail 'A publicação sem SQL exige migrations idênticas.'
    return
  fi
  if [[ -n ${MEDICO_RELEASE_SHA:-} ]]; then
    local diff_migrations incremental=$EVIDENCIA
    if [[ "$BASE" == "$BASE_AGENDA" ]]; then incremental=$AGENDA; fi
    if [[ "$BASE" == "$BASE_PAGAMENTOS" ]]; then incremental=$PAGAMENTOS; fi
    diff_migrations="$(git -C "$GIT_SOURCE" diff --name-status "$BASE" "$SHA" -- supabase/migrations)"
    local esperado=$'A\t'"supabase/migrations/$incremental"
    if [[ "$EXPERIENCIA" == 1 ]]; then
      esperado+=$'\nA\t'"supabase/migrations/$DEMONSTRATIVOS"$'\nA\t'"supabase/migrations/$EDICAO"
    fi
    if [[ "$BASE" == "$BASE_CONTADOR" ]]; then esperado=$'A\t'"supabase/migrations/$COBRANCAS"; fi
    [[ "$diff_migrations" == "$esperado" ]] || fail 'O candidato deve acrescentar exclusivamente as migrations autorizadas.'
  else
    [[ "$(git -C "$GIT_SOURCE" rev-list --count "$BASE..$SHA")" == 6 ]] || fail 'Ancestralidade diferente da aprovada.'
  fi
}

storage_preflight() {
  [[ -f "$RCLONE_CONF" && ! -L "$RCLONE_CONF" && -O "$RCLONE_CONF" &&
      "$(stat -c '%a' "$RCLONE_CONF")" == 600 && "$(findmnt -n -o TARGET --target "$RCLONE_CONF")" == "$BACKUP_ROOT" ]] ||
    fail 'Configuração rclone anterior ausente, fora do volume ou sem modo 600.'
  python3 - "$RCLONE_CONF" "$S3_REMOTE" <<'PY'
from configparser import ConfigParser
from sys import argv, exit
config = ConfigParser(interpolation=None)
config.read(argv[1], encoding="utf-8")
if not config.has_section(argv[2]):
    exit("Remote S3 esperado ausente.")
prod = config[argv[2]]
if prod.get("type") != "s3" or not all(prod.get(key) for key in ("access_key_id", "secret_access_key")):
    exit("Remote precisa usar S3 com credenciais próprias.")
if prod.get("region") not in (None, "", "us-west-2") or prod.getboolean("env_auth", fallback=False):
    exit("Região ou origem das credenciais S3 diferente do esperado.")
PY
  psql_prod -Atc 'select id from storage.buckets order by id' > "$RUN/storage-buckets.txt"
  grep -qx medico-documentos "$RUN/storage-buckets.txt"
  grep -qx medico-backups "$RUN/storage-buckets.txt"
  : > "$RUN/storage-tamanhos.jsonl"
  while IFS= read -r bucket; do
    [[ "$bucket" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || fail 'Nome de bucket fora do padrão.'
    # Lista objetos no endpoint de produção com as credenciais anteriores, sem copiar ou escrever no S3.
    rclone_prod size --json "$S3_REMOTE:$bucket" >> "$RUN/storage-tamanhos.jsonl"
  done < "$RUN/storage-buckets.txt"
}

espaço() {
  local dados objetos imagem contexto necessidade build livre raiz livre_docker
  confirmar_run "$RUN"
  raiz="$(docker info --format '{{.DockerRootDir}}')"
  [[ -d "$raiz" ]] || fail 'Diretório efetivo do Docker não é visível no host.'
  livre_docker="$(df -PB1 -- "$raiz" | awk 'NR==2 {print $4}')"
  build=${BUILD_MIN_BYTES:-16106127360}
  [[ "$build" =~ ^[1-9][0-9]{0,14}$ && "$livre_docker" =~ ^[0-9]+$ ]] || fail 'Valor inválido para a reserva de build.'
  (( livre_docker >= build )) || fail 'Espaço insuficiente no filesystem do Docker para o build estimado.'
  if [[ "$1" == build ]]; then
    printf 'Docker livre: %s bytes. Reserva estimada de build: %s bytes.\n' "$livre_docker" "$build"
    return
  fi
  dados="$(psql_prod -Atc 'select pg_database_size(current_database())')"
  objetos="$(python3 -c '
import json
import sys
medidas = [json.loads(linha) for linha in sys.stdin if linha.strip()]
if not medidas or any(m.get("sizeless", 0) for m in medidas):
    sys.exit("Inventário S3 incompleto para dimensionar o backup.")
print(sum(m["bytes"] for m in medidas))
' < "$RUN/storage-tamanhos.jsonl")"
  imagem="$(docker image inspect --format '{{.Size}}' "$OLD")"
  contexto="$(git -C "$GIT_SOURCE" ls-tree -rl "$SHA" | awk '$4 ~ /^[0-9]+$/ {s+=$4} END {printf "%.0f\n", s}')"
  for n in "$dados" "$objetos" "$imagem" "$contexto"; do
    [[ "$n" =~ ^[0-9]+$ ]] || fail 'Não foi possível estimar os bytes de backup.'
  done
  necessidade=$(( (dados + objetos + imagem + contexto) * 5 / 4 + 1073741824 ))
  if [[ "$(stat -c '%d' "$raiz")" == "$(stat -c '%d' "$RUN")" ]]; then necessidade=$(( necessidade + build )); fi
  livre="$(df -PB1 -- "$RUN" | awk 'NR==2 {print $4}')"
  printf 'Volume livre: %s bytes. Backup + margem: %s bytes (banco=%s, S3=%s, imagem=%s, contexto=%s).\n' \
    "$livre" "$necessidade" "$dados" "$objetos" "$imagem" "$contexto"
  printf 'Docker livre: %s bytes. Reserva estimada de build: %s bytes.\n' "$livre_docker" "$build"
  (( livre >= necessidade )) || fail 'Volume criptografado sem espaço para a estimativa de backup e imagem.'
}

verify_sql_files() {
  if [[ "$BASE" == "$BASE_CONTADOR" ]]; then
    (cd -- "$RUN/sql" && sha256sum -c <<'SUMS'
c51c1bda8b34aadf095f2fc574aadd0d7b0ae77065340c4ed226f9ff74f7bbf2  20261212165340_area_medica_cobrancas_conferidas.sql
SUMS
    )
    return
  fi
  if [[ "$EXPERIENCIA" == 1 ]]; then
    (cd -- "$RUN/sql" && sha256sum -c <<'SUMS'
56b88ca0c78910fd3f6eab947d60c56a797a20c0bde05cc96c6c1626c1f0faa3  20261209235711_area_medica_pagamentos_e_revisao_agenda.sql
2b85ea12c9dc3a5f27a9f6488baafece090c9a7041e4f9ef358105985d1246f8  20261210134834_area_medica_automacao_demonstrativos.sql
a7e66388b96be18ef5fa843f75ac65bc1151369788f7f93cc291528e6858aa0b  20261210175903_area_medica_edicao_cirurgias.sql
SUMS
    )
    return
  fi
  if [[ "$BASE" == "$BASE_PAGAMENTOS" ]]; then
    (cd -- "$RUN/sql" && sha256sum -c <<'SUMS'
56b88ca0c78910fd3f6eab947d60c56a797a20c0bde05cc96c6c1626c1f0faa3  20261209235711_area_medica_pagamentos_e_revisao_agenda.sql
SUMS
    )
    return
  fi
  if [[ "$BASE" == "$BASE_AGENDA" ]]; then
    (cd -- "$RUN/sql" && sha256sum -c <<'SUMS'
5826b3cbbe59758d9f5046b38138e842dc5fb5423c86777b8482113904ce07c9  20261209183001_area_medica_agenda_cirurgias.sql
SUMS
    )
    return
  fi
  if [[ -n ${MEDICO_RELEASE_SHA:-} ]]; then
    (cd -- "$RUN/sql" && sha256sum -c <<'SUMS'
ee7bd5c611b723d06d64fa74f01f20bb198a100f1105d54f7a6d6637a57a0c41  20261209183000_area_medica_evidencia_fiscal.sql
SUMS
    )
    return
  fi
  (cd -- "$RUN/sql" && sha256sum -c <<'SUMS'
ce57b0699633d2055babdabd30c9d3d8534bfe7542d3c7649a52cdc11aa6d790  20261208194303_area_medica_cnpj_alfanumerico.sql
a80455eaae6afd76e3943214d8ab4672d6ab40b587f58d21cf4b9cc15a5470ab  20261209120000_area_medica_timestamp_pedido.sql
SUMS
  )
}

use_backup() {
  test -f "$RUN/backup.sha256" && test -f "$RUN/storage.sha256" || fail 'Backup ainda não concluído.'
  (cd -- "$RUN" && sha256sum --quiet --check backup.sha256)
  if [[ "$SEM_SQL" == 1 && -s "$RUN/storage.sha256" ]]; then
    (cd -- "$RUN" && sha256sum --quiet --check storage.sha256)
  fi
  [[ "$(image_id "$ROLLBACK")" == "$(cat "$RUN/imagem-anterior.id")" ]] || fail 'Imagem de retorno divergente.'
}

read_only_check() {
  local sql=/ops/verificar.sql
  if [[ -n ${MEDICO_RELEASE_SHA:-} ]]; then sql=/ops/verificar-fiscal.sql; fi
  if [[ "$BASE" == "$BASE_AGENDA" ]]; then sql=/ops/verificar-agenda.sql; fi
  if [[ "$BASE" == "$BASE_PAGAMENTOS" ]]; then sql=/ops/verificar-pagamentos.sql; fi
  if [[ "$EXPERIENCIA" == 1 ]]; then sql=/ops/verificar-experiencia.sql; fi
  if [[ "$BASE" == "$BASE_CONTADOR" ]]; then sql=/ops/verificar-cobrancas.sql; fi
  if [[ "$SEM_SQL" == 1 ]]; then
    sql=/ops/verificar-cobrancas.sql
    psql_prod -Atc "select to_regprocedure('public.confirmar_condicao_hospitalar_medica(uuid,uuid,jsonb)') is not null" |
      grep -qx t || fail 'Schema base de cobranças ausente. A publicação sem SQL não pode prosseguir.'
  fi
  psql_prod -c 'begin read only' -f "$sql" -c rollback
}

switch_to() {
  local staged=$1 image=$2 pilot=$3 mode=${4:-paused} arquivo
  check_block
  expected="$(image_id "$image")"
  dc "$staged" config --quiet
  arquivo="$(mktemp "$PROD/.compose-ativo.XXXXXXXX")"
  install -m 600 -- "$staged" "$arquivo"
  mv -T -- "$arquivo" "$COMPOSE"
  dc "$COMPOSE" up -d --no-deps --no-build --pull never --force-recreate --wait --wait-timeout 120 app
  [[ "$(running_id)" == "$expected" ]] || fail 'Container usa imagem diferente. Execute o rollback.'
  python3 "$OPS/compose.py" runtime "$COMPOSE" "$pilot" "${snapshot:-}" "$mode"
  check_block
  docker inspect --format 'Container {{.Name}}: {{.State.Status}}, imagem {{.Image}}' "$APP"
}

[[ $# -ge 2 ]] || fail "Uso: bash $OPS/operar.sh fase /caminho/absoluto/backup [UUID]"
PHASE=$1 RUN=$2 PILOT=${3:-}
if [[ "$SEM_SQL" == 1 ]]; then
  case "$PHASE" in
    conferir|backup|construir|trocar|rollback) ;;
    *) fail 'Fase indisponível na publicação sem SQL.' ;;
  esac
fi
confirmar_run "$RUN"
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
export GIT_OPTIONAL_LOCKS=0
cd "$PROD"
test -f .env && test -f "$COMPOSE" && test ! -L "$COMPOSE" || fail 'Diretório de produção ou Compose inesperados.'
exec 9>"$PROD/.2bsupply-medico-operacao.lock"
flock -n 9 || fail 'Já existe uma operação deste pacote em andamento.'
ROLLBACK="2bsupply-ia-app:rollback-${BASE:0:12}-$(basename "$RUN")"
sqls=("$CNPJ" "$PEDIDO")
snapshot=''
if [[ -n ${MEDICO_RELEASE_SHA:-} ]]; then sqls=("$EVIDENCIA"); fi
if [[ "$BASE" == "$BASE_AGENDA" ]]; then
  sqls=("$AGENDA")
  snapshot="$RUN/flags-originais.json"
fi
if [[ "$BASE" == "$BASE_PAGAMENTOS" ]]; then
  sqls=("$PAGAMENTOS")
  snapshot="$RUN/flags-originais.json"
fi

if [[ "$EXPERIENCIA" == 1 ]]; then sqls=("$PAGAMENTOS" "$DEMONSTRATIVOS" "$EDICAO"); fi
if [[ "$BASE" == "$BASE_CONTADOR" ]]; then
  sqls=("$COBRANCAS")
  snapshot="$RUN/flags-originais.json"
fi
if [[ "$SEM_SQL" == 1 ]]; then sqls=(); fi

case "$PHASE" in
  conferir)
    check_live
    [[ "$(running_id)" == "$(image_id "$OLD")" ]] || fail 'Imagem atual diferente da esperada.'
    source_ref
    if [[ "$SEM_SQL" == 1 ]]; then
      python3 "$OPS/compose.py" validar-piloto-documental
    elif [[ "$BASE" == "$BASE_CONTADOR" ]]; then
      python3 "$OPS/compose.py" antes-contador
    elif [[ -n "$snapshot" ]]; then
      python3 "$OPS/compose.py" validar-origem
    else
      python3 "$OPS/compose.py" antes
    fi
    docker compose version
    df -h "$RUN" "$PROD"
    git -C "$GIT_SOURCE" status --short --branch
    git -C "$GIT_SOURCE" diff --name-status "$BASE" "$SHA" -- supabase/migrations
    nginx -t
    db
    read_only_check
    docker image inspect "$RCLONE_IMAGE" >/dev/null || fail 'Imagem rclone fixada não está disponível localmente.'
    storage_preflight
    espaço backup
    ;;
  backup)
    check_live
    [[ "$(running_id)" == "$(image_id "$OLD")" ]] || fail 'Imagem atual diferente da esperada.'
    source_ref
    if [[ "$SEM_SQL" == 1 ]]; then python3 "$OPS/compose.py" validar-piloto-documental; fi
    db
    read_only_check
    storage_preflight
    espaço backup
    mkdir -- "$RUN/sql" "$RUN/storage"
    cp -- .env "$RUN/dotenv"
    cp -- "$COMPOSE" "$RUN/compose-original.yml"
    cp -- "$BLOCK" "$RUN/nginx-bloqueio.flag"
    extras=()
    if [[ "$BASE" == "$BASE_CONTADOR" ]]; then python3 "$OPS/compose.py" antes-contador; fi
    if [[ -n "$snapshot" ]]; then
      python3 "$OPS/compose.py" snapshot-flags "$snapshot"
      extras+=(flags-originais.json)
    fi
    docker inspect --format '{{.Image}}' "$APP" > "$RUN/imagem-anterior.id"
    docker image tag "$(cat "$RUN/imagem-anterior.id")" "$ROLLBACK"
    docker image save -o "$RUN/imagem-anterior.tar" "$ROLLBACK"
    for arquivo in "${sqls[@]}"; do
      git -C "$GIT_SOURCE" show "$SHA:supabase/migrations/$arquivo" > "$RUN/sql/$arquivo"
    done
    if [[ "$SEM_SQL" != 1 ]]; then verify_sql_files; fi
    psql_prod -Atc "select nspname from pg_namespace where nspname='medico_interno'" | grep -qx medico_interno
    pg_client pg_dump -w -Fc -f /backup/banco.dump "${DUMP_SCHEMAS[@]}"
    pg_client pg_restore --list /backup/banco.dump > "$RUN/banco.toc"
    grep -Eq 'TABLE DATA auth users ' "$RUN/banco.toc"
    grep -Eq 'TABLE DATA storage objects ' "$RUN/banco.toc"
    grep -Eq 'TABLE DATA public medico_documentos ' "$RUN/banco.toc"
    pg_client pg_restore --file=/dev/null /backup/banco.dump
    while IFS= read -r bucket; do
      [[ "$bucket" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || fail 'Nome de bucket fora do padrão. Verifique o inventário antes de prosseguir.'
      mkdir -- "$RUN/storage/$bucket"
      rclone_prod copy "$S3_REMOTE:$bucket" "/backup/storage/$bucket"
      rclone_prod check --download "$S3_REMOTE:$bucket" "/backup/storage/$bucket"
    done < "$RUN/storage-buckets.txt"
    (cd "$RUN" && find storage -type f -print0 | sort -z | xargs -0r sha256sum > storage.sha256
      sha256sum banco.dump banco.toc storage-buckets.txt storage.sha256 dotenv compose-original.yml nginx-bloqueio.flag imagem-anterior.tar imagem-anterior.id "${extras[@]}" "${sqls[@]/#/sql/}" > backup.sha256
      sha256sum --quiet --check backup.sha256
      if [[ -s storage.sha256 ]]; then sha256sum --quiet --check storage.sha256; fi)
    printf 'Backup concluído. Confirme a cópia protegida e a restauração antes da próxima fase.\n'
    ;;
  construir)
    check_live
    use_backup
    source_ref
    espaço build
    test ! -e "$RUN/contexto"
    mkdir -- "$RUN/contexto"
    git -C "$GIT_SOURCE" archive --format=tar "$SHA" | tar -xf - -C "$RUN/contexto"
    test "$(cat "$RUN/contexto/Dockerfile" | grep -c '^ARG NEXT_PUBLIC_')" -eq 3
    test ! -f "$RUN/contexto/.env"
    test ! -f "$RUN/contexto/.env.local"
    if docker image inspect "$NEW" >/dev/null 2>&1; then fail 'A tag candidata já existe. Não sobrescreva a imagem.'; fi
    staged="$RUN/compose-candidato.yml"
    cmp -s .env "$RUN/dotenv" && cmp -s "$COMPOSE" "$RUN/compose-original.yml" || fail 'A configuração mudou após o backup.'
    python3 "$OPS/compose.py" render "$COMPOSE" "$staged" "$NEW" '' "$snapshot"
    python3 "$OPS/compose.py" build "$staged" "$RUN/contexto" "$snapshot"
    docker run --rm --pull never --network none --entrypoint sh "$NEW" -ec 'test -s /app/server.js && test -s /app/public/fonts/inter/latin.woff2 && test -d /app/.next/static'
    if [[ "$SEM_SQL" == 1 ]]; then
      python3 "$OPS/compose.py" render "$COMPOSE" "$RUN/compose-operacao.yml" "$NEW" '' '' controlado
      python3 "$OPS/compose.py" render "$COMPOSE" "$RUN/compose-rollback.yml" "$ROLLBACK" '' '' controlado
      staged="$RUN/compose-operacao.yml"
    else
      python3 "$OPS/compose.py" render "$COMPOSE" "$RUN/compose-rollback.yml" "$ROLLBACK" '' "$snapshot"
    fi
    if [[ -n "$snapshot" ]]; then
      python3 "$OPS/compose.py" render "$COMPOSE" "$RUN/compose-restaurado.yml" "$NEW" '' "$snapshot" restore
      sha256sum "$RUN/compose-restaurado.yml" > "$RUN/compose-restaurado.sha256"
    fi
    sha256sum "$RUN/compose-rollback.yml" "$staged" > "$RUN/compose-rollback.sha256"
    image_id "$NEW" > "$RUN/imagem-candidata.id"
    ;;
  pausar-automacoes)
    [[ -n "$snapshot" ]] || fail 'Fase exclusiva da Agenda.'
    check_live
    use_backup
    cmp -s .env "$RUN/dotenv" && cmp -s "$COMPOSE" "$RUN/compose-original.yml" || fail 'A configuração mudou após o backup.'
    [[ "$(running_id)" == "$(cat "$RUN/imagem-anterior.id")" ]] || fail 'Imagem em uso diferente da base.'
    sha256sum --quiet --check "$RUN/compose-rollback.sha256"
    python3 "$OPS/compose.py" compare-flags "$snapshot"
    date -u +%FT%TZ > "$RUN/janela-inicio.utc"
    switch_to "$RUN/compose-rollback.yml" "$ROLLBACK" ''
    ;;
  migrar)
    check_live
    use_backup
    if [[ -n "$snapshot" ]]; then
      [[ "$(running_id)" == "$(cat "$RUN/imagem-anterior.id")" ]] || fail 'Pause as automações na imagem anterior primeiro.'
      cmp -s "$COMPOSE" "$RUN/compose-rollback.yml" || fail 'Compose da base pausada divergente.'
      python3 "$OPS/compose.py" runtime "$COMPOSE" '' "$snapshot"
    elif [[ "$BASE" == "$BASE_CONTADOR" ]]; then
      python3 "$OPS/compose.py" antes-contador
    else
      python3 "$OPS/compose.py" antes
    fi
    verify_sql_files
    [[ "$(image_id "$NEW")" == "$(cat "$RUN/imagem-candidata.id")" ]] || fail 'Imagem candidata não verificada.'
    db
    read_only_check
    if [[ "$BASE" == "$BASE_CONTADOR" ]]; then
      psql_prod -v "cobrancas_sql=/backup/sql/$COBRANCAS" -f /ops/migrar-cobrancas.sql | tee "$RUN/migracao.log"
    elif [[ "$EXPERIENCIA" == 1 ]]; then
      psql_prod -v "pagamentos_sql=/backup/sql/$PAGAMENTOS" -v "demonstrativos_sql=/backup/sql/$DEMONSTRATIVOS" \
        -v "edicao_sql=/backup/sql/$EDICAO" -f /ops/migrar-experiencia.sql | tee "$RUN/migracao.log"
    elif [[ "$BASE" == "$BASE_PAGAMENTOS" ]]; then
      psql_prod -v "pagamentos_sql=/backup/sql/$PAGAMENTOS" -f /ops/migrar-pagamentos.sql | tee "$RUN/migracao.log"
    elif [[ "$BASE" == "$BASE_AGENDA" ]]; then
      psql_prod -v "agenda_sql=/backup/sql/$AGENDA" -f /ops/migrar-agenda.sql | tee "$RUN/migracao.log"
    elif [[ -n ${MEDICO_RELEASE_SHA:-} ]]; then
      psql_prod -v "evidencia_sql=/backup/sql/$EVIDENCIA" -f /ops/migrar-fiscal.sql | tee "$RUN/migracao.log"
    else
      psql_prod -v "cnpj_sql=/backup/sql/$CNPJ" -v "envio_sql=/backup/sql/$PEDIDO" -f /ops/migrar.sql | tee "$RUN/migracao.log"
    fi
    read_only_check
    touch "$RUN/schema-validado"
    ;;
  trocar)
    check_live
    use_backup
    if [[ "$SEM_SQL" == 1 ]]; then
      [[ "${APROVAR_JANELA_SHA:-}" == "$SHA" && "${ACEITE_AUTENTICADO_SHA:-}" == "$SHA" ]] ||
        fail 'A troca exige janela e aceite autenticado para o SHA autorizado.'
      backup_hash="$(sha256sum "$RUN/backup.sha256" | cut -d ' ' -f1)"
      [[ "${RESTORE_MANIFESTO_SHA256:-}" == "$backup_hash" ]] ||
        fail 'Confirme o ensaio de restauração para este manifesto.'
      source_ref
      sha256sum --quiet --check "$RUN/compose-rollback.sha256"
      [[ "$(running_id)" == "$(cat "$RUN/imagem-anterior.id")" &&
         "$(image_id "$NEW")" == "$(cat "$RUN/imagem-candidata.id")" ]] || fail 'Imagem base ou candidata divergente.'
      cmp -s .env "$RUN/dotenv" && cmp -s "$COMPOSE" "$RUN/compose-original.yml" || fail 'A configuração mudou após o backup.'
      python3 "$OPS/compose.py" validar-piloto-documental
      bash "$OPS/disponibilidade.sh" antes "$RUN"
      date -u +%FT%TZ > "$RUN/janela-inicio.utc"
      switch_to "$RUN/compose-operacao.yml" "$NEW" '' controlado
      bash "$OPS/disponibilidade.sh" candidato "$RUN"
      date -u +%FT%TZ > "$RUN/container-disponivel.utc"
      exit 0
    fi
    test -f "$RUN/schema-validado"
    [[ "$(image_id "$NEW")" == "$(cat "$RUN/imagem-candidata.id")" ]] || fail 'Imagem candidata não verificada.'
    antes="$RUN/compose-original.yml"
    if [[ -n "$snapshot" ]]; then antes="$RUN/compose-rollback.yml"; fi
    cmp -s .env "$RUN/dotenv" && cmp -s "$COMPOSE" "$antes" || fail 'A configuração mudou após o backup ou pausa.'
    test -f "$RUN/compose-candidato.yml"
    # Confere o modelo atual mais uma vez antes da troca.
    python3 "$OPS/compose.py" render "$RUN/compose-original.yml" "$RUN/compose-troca.yml" "$NEW" '' "$snapshot"
    cmp -s "$RUN/compose-troca.yml" "$RUN/compose-candidato.yml" || fail 'Compose candidato divergente.'
    if [[ -z "$snapshot" ]]; then date -u +%FT%TZ > "$RUN/janela-inicio.utc"; fi
    switch_to "$RUN/compose-troca.yml" "$NEW" ''
    date -u +%FT%TZ > "$RUN/container-disponivel.utc"
    ;;
  restaurar-automacoes)
    [[ -n "$snapshot" && -f "$RUN/schema-validado" && -f "$RUN/container-disponivel.utc" ]] || fail 'Fase exige o candidato da Agenda validado.'
    check_live
    use_backup
    [[ "$(running_id)" == "$(cat "$RUN/imagem-candidata.id")" ]] || fail 'Imagem em uso diferente do candidato.'
    cmp -s .env "$RUN/dotenv" && cmp -s "$COMPOSE" "$RUN/compose-candidato.yml" || fail 'Compose ou .env mudou após a troca.'
    sha256sum --quiet --check "$RUN/compose-restaurado.sha256"
    bash "$OPS/disponibilidade.sh" candidato "$RUN"
    switch_to "$RUN/compose-restaurado.yml" "$NEW" '' restore
    date -u +%FT%TZ > "$RUN/automacoes-restauradas.utc"
    ;;
  rollback)
    check_block
    use_backup
    cmp -s .env "$RUN/dotenv" || fail '.env mudou após o backup. Revise sem sobrescrever credenciais.'
    sha256sum --quiet --check "$RUN/compose-rollback.sha256"
    modo=paused
    if [[ "$SEM_SQL" == 1 ]]; then modo=controlado; fi
    switch_to "$RUN/compose-rollback.yml" "$ROLLBACK" '' "$modo"
    date -u +%FT%TZ > "$RUN/rollback.utc"
    ;;
  conferir-piloto|piloto|pausar-piloto)
    [[ -z "$snapshot" || "$BASE" == "$BASE_CONTADOR" ]] || fail 'Para a Agenda, restaure o snapshot original das automações.'
    check_live
    use_backup
    [[ "$(running_id)" == "$(cat "$RUN/imagem-candidata.id")" ]] || fail 'Piloto exige candidato em execução.'
    if [[ "$PHASE" != pausar-piloto ]]; then
      [[ "$PILOT" == "$PILOT_APPROVED" ]] || fail 'UUID diferente do piloto aprovado.'
      etapas=",${MEDICO_ETAPAS_PILOTO:-documentos},"
      if [[ "$BASE" == "$BASE_CONTADOR" && ( "$etapas" == *,pagamentos,* || "$etapas" == *,demonstrativos,* || "$etapas" == *,divergencias,* ) ]]; then
        [[ -f "$RUN/schema-validado" ]] || fail 'Valide o schema antes de conferir a Etapa 5.'
        if [[ "$PHASE" == piloto ]]; then
          [[ "${APROVAR_COBRANCAS_HOSPITALARES:-}" == "$PILOT" ]] || fail 'Registre a autorização separada para a Etapa 5.'
        fi
      fi
      exigir_documentos=false
      if [[ "$etapas" == *,documentos,* ]]; then exigir_documentos=true; fi
      db
      psql_prod -v "piloto=$PILOT" -v "exigir_documentos=$exigir_documentos" -f /ops/piloto.sql
      if [[ "$PHASE" == conferir-piloto ]]; then exit 0; fi
      if [[ -n ${MEDICO_RELEASE_SHA:-} ]]; then
        [[ -n ${MEDICO_ETAPAS_PILOTO:-} && "${APROVAR_PILOTO_FINANCEIRO:-}" == "$PILOT" ]] || fail 'Informe as etapas e a autorização específica.'
      else
        [[ "${APROVAR_PILOTO_DOCUMENTOS:-}" == "$PILOT" ]] || fail 'Registre a autorização específica do piloto após conferir o backlog.'
      fi
    else
      PILOT=''
    fi
    staged="$RUN/compose-$PHASE-$(date -u +%Y%m%dT%H%M%S)-$$.yml"
    python3 "$OPS/compose.py" render "$COMPOSE" "$staged" "$NEW" "$PILOT"
    switch_to "$staged" "$NEW" "$PILOT"
    ;;
  webhooks)
    db
    inicio="${3:?Informe início UTC}"
    fim="${4:?Informe fim UTC}"
    psql_prod -v "inicio=$inicio" -v "fim=$fim" -f /ops/webhooks.sql
    ;;
  *) fail 'Fases: conferir, backup, construir, pausar-automacoes, migrar, trocar, restaurar-automacoes, rollback, webhooks, conferir-piloto, piloto, pausar-piloto.' ;;
esac
