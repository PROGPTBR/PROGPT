#!/usr/bin/env bash
set -euo pipefail

uuid='^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$'
[[ $# -eq 1 && "$1" =~ $uuid ]] || { echo 'Informe o UUID do piloto fictício.' >&2; exit 2; }
piloto=${1,,}
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
compose=(docker compose --env-file .env.hml -f compose.hml.yaml)
captura=$("${compose[@]}" ps --status running -q mailpit)
[[ "$captura" =~ ^[0-9a-f]+$ ]]
rede=$(docker inspect --format '{{if eq (len .NetworkSettings.Networks) 1}}{{range $rede, $conf := .NetworkSettings.Networks}}{{$rede}}{{end}}{{end}}' "$captura")
[[ -n "$rede" && "$(docker network inspect --format '{{.Internal}}' "$rede")" == true ]]
[[ "$(docker inspect --format '{{len .HostConfig.PortBindings}}' "$captura")" == 0 ]]
docker inspect "$captura" | "${compose[@]}" exec -T web node -e '
  const dados = JSON.parse(require("node:fs").readFileSync(0, "utf8"))[0].Config;
  const ativo = new Map(dados.Env.map((e) => [e.split("=")[0], e.slice(e.indexOf("=") + 1)]));
  const externo = [...ativo].some(([nome, valor]) => valor && /^MP_SMTP_(RELAY|FORWARD)/.test(nome));
  if (externo || (dados.Cmd ?? []).some((v) => /relay|forward/i.test(v))
    || ativo.get("MP_SMTP_REQUIRE_STARTTLS") !== "true" || !ativo.get("MP_SMTP_AUTH")) {
    console.error("Mailpit fora da configuração isolada de captura.");
    process.exit(2);
  }
'
relatorio=$("${compose[@]}" exec -T -e "HML_MEDICO_PILOTO=$piloto" -e HML_MEDICO_AUDITORIA_STDIN=1 web node - < scripts/conferir-homologacao-medica.cjs)
[[ -n "$relatorio" ]] || { echo 'A conferência terminou sem relatório.' >&2; exit 1; }
printf '%s\n' "$relatorio"
