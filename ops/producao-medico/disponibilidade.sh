#!/usr/bin/env bash
set -euo pipefail
umask 077

base=https://2bsupply.ia.br
OPS="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "$OPS/volume.sh"
mode=${1:?Informe antes, candidato ou rollback}
RUN=${2:?Informe o diretório privado no volume criptografado}
[[ "$mode" == antes || "$mode" == candidato || "$mode" == rollback ]]
confirmar_run "$RUN"
test -f /etc/nginx/2bsupply-medico-bloqueio.flag
tmp="$(mktemp "$RUN/.smoke.XXXXXXXX")"
trap 'rm -f -- "$tmp"' EXIT

consultar() {
  local method=$1 route=$2 expected=$3 status
  if [[ "$method" == POST ]]; then
    status=$(curl -sS --max-time 20 --output "$tmp" --write-out '%{http_code}' \
      -X POST -H 'Content-Type: application/json' --data-binary '{}' "$base$route")
  else
    status=$(curl -sS --max-time 20 --output "$tmp" --write-out '%{http_code}' "$base$route")
  fi
  printf '%s %s %s\n' "$method" "$route" "$status"
  [[ "$status" =~ $expected ]] || { printf 'HTTP inesperado em %s\n' "$route" >&2; exit 1; }
}

for route in / /login /planos /atualizacoes; do consultar GET "$route" '^200$'; done
consultar GET /medicos '^200$'
if [[ "${MEDICO_RELEASE_SEM_SQL:-0}" == 1 ]]; then
  consultar GET /area-medica '^(302|303|307|308|401|403)$'
else
  consultar GET /area-medica '^(200|301|302|303|307|308)$'
fi
for route in enviar avisos direto acessos/mensagem automacoes btg whatsapp; do
  consultar GET "/api/medico/$route" '^(403|503)$'
done
consultar POST /api/medico/entradas/confirmar-nota '^401$'
consultar POST /api/medico/banco '^401$'
if [[ "$mode" == candidato ]]; then consultar GET /fonts/inter/latin.woff2 '^200$'; fi

# Assinatura/token ausentes. Estas rotas rejeitam antes de processar evento.
consultar POST /api/assistants/comprador/inbound '^401$'
consultar POST /api/proc2pay/inbound '^401$'
consultar POST /api/billing/webhook/asaas '^401$'
consultar POST /api/webhooks/asaas '^401$'
if [[ "${MEDICO_RELEASE_SEM_SQL:-0}" == 1 ]]; then
  consultar GET /api/health '^200$'
else
  consultar GET /api/health '^(200|503)$'
fi
python3 - "$tmp" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as f:
    checks = json.load(f)["checks"]
if checks.get("supabase") != "ok":
    sys.exit("Health da aplicação não confirmou Supabase.")
for name in ("supabase", "openai", "voyage", "cohere"):
    print(f"health {name}: {'ok' if checks.get(name) == 'ok' else 'falhou'}")
PY
