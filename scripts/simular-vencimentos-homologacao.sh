#!/usr/bin/env bash
set -euo pipefail

uuid='^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$'
[[ $# -eq 2 && "$1" =~ $uuid && "$2" =~ $uuid ]] || { echo 'Informe UUID do piloto e do demonstrativo sintético.' >&2; exit 2; }
piloto=$1
nota=$2
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

# Inspeciona configuração efetiva, destinos e Mailpit antes de solicitar a senha do banco.
bash scripts/conferir-homologacao-medica.sh "$piloto" > /dev/null
ref=gghkicxxauppbyrxjhpx
[[ "${PGHOST:-}" =~ ^[a-z0-9.-]+\.pooler\.supabase\.com$ && -r "${PGSSLROOTCERT:-}" ]] || {
  echo 'Configure o hostname do Session Pooler de homologação e a CA confiável.' >&2
  exit 2
}
host=$PGHOST
ca=$PGSSLROOTCERT
unset PGSERVICE PGSERVICEFILE PGPASSWORD PGOPTIONS PGHOSTADDR
export PGHOST="$host" PGPORT=5432 PGDATABASE=postgres PGUSER="postgres.$ref" PGSSLMODE=verify-full PGSSLROOTCERT="$ca"
psql -X -W -v ON_ERROR_STOP=1 -v "piloto=$piloto" -v "nota=$nota" -f scripts/simular-vencimentos-homologacao.sql
