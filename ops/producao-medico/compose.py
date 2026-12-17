import json
import os
import re
import subprocess
import sys
from pathlib import Path
from uuid import UUID

REF = "yxpxibmqdazyhpyohwqa"
APP_URL = "https://2bsupply.ia.br"
DB_URL = f"https://{REF}.supabase.co"
CANDIDATE = os.environ.get("MEDICO_RELEASE_SHA", "6d2561a98eea89407c96a428d80775f05e8dc1cd")
CONTAINER = "2bsupply-ia-app-1"
PILOTO_DOCUMENTOS = "2a81defc-63a7-4dd1-bd03-8024975d6bcc"
PUBLIC = ("NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_TURNSTILE_SITE_KEY")
FLAGS = {
    name: "false"
    for name in (
        "AREA_MEDICA_AUTOMACOES", "AREA_MEDICA_DOCUMENTOS_AUTO", "AREA_MEDICA_FATURAMENTO_AUTO",
        "AREA_MEDICA_COBRANCA_AUTO", "AREA_MEDICA_BTG", "AREA_MEDICA_AVISOS",
    )
}
FLAGS.update(AREA_MEDICA_AUTOMACOES_PILOTOS="", AREA_MEDICA_DOCUMENTOS_PILOTOS="")
ETAPAS = {
    "documentos": "AREA_MEDICA_DOCUMENTOS_AUTO",
    "pedidos": "AREA_MEDICA_PEDIDOS_NOTA_AUTO",
    "lembretes": "AREA_MEDICA_LEMBRETES_CONTADOR_AUTO",
    "receber-nota": "AREA_MEDICA_RECEBER_NOTA_CONTADOR",
    "validar-nota": "AREA_MEDICA_VALIDAR_NOTA_AUTO",
    "envio-manual": "AREA_MEDICA_ENCAMINHAMENTO_MANUAL_AUTO",
    "envio-fiscal": "AREA_MEDICA_ENCAMINHAMENTO_FISCAL_AUTO",
    "pagamentos": "AREA_MEDICA_COBRANCA_AUTO",
    "demonstrativos": "AREA_MEDICA_SOLICITAR_DEMONSTRATIVO_AUTO",
    "divergencias": "AREA_MEDICA_QUESTIONAR_DIVERGENCIA_AUTO",
}
FLAGS.update(dict.fromkeys(ETAPAS.values(), "false"))
SECRET_REF = re.compile(r"\$\{[A-Za-z_][A-Za-z0-9_]*(?::?-|(?::\?|\?)[^{}]*)?\}")


def require(condition, error):
    if not condition:
        raise ValueError(error)


def flags(pilot):
    result = FLAGS.copy()
    if pilot:
        require(str(UUID(pilot)) == pilot, "UUID do piloto deve estar no formato canônico.")
        etapas = os.environ.get("MEDICO_ETAPAS_PILOTO", "documentos").split(",")
        require(all(etapa in ETAPAS for etapa in etapas), "Etapa de liberação desconhecida.")
        result.update(AREA_MEDICA_AUTOMACOES="true", AREA_MEDICA_AUTOMACOES_PILOTOS=pilot,
                      AREA_MEDICA_DOCUMENTOS_PILOTOS=pilot)
        result.update({ETAPAS[etapa]: "true" for etapa in etapas})
    return result


def run(*args):
    # A configuração resolvida contém segredos. Nunca ecoar stdout ou stderr.
    result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=False)
    require(result.returncode == 0, f"Falha de {args[0]} ao conferir o Compose ou container. Saída suprimida.")
    return result.stdout


def model(path, raw=False):
    root = Path.cwd()
    args = ["docker", "compose", "--project-name", "2bsupply-ia",
            "--project-directory", str(root), "--env-file", str(root / ".env"),
            "-f", str(path), "config", "--format", "json"]
    if raw:
        args.extend(("--no-interpolate", "--no-env-resolution", "--no-path-resolution"))
    return json.loads(run(*args))


def current():
    data = json.loads(run("docker", "inspect", CONTAINER))[0]["Config"]
    return dict(v.split("=", 1) for v in data["Env"] if "=" in v)


def snapshot_flags(path):
    active = current()
    validate_origin(active)
    with Path(path).open("x", encoding="utf-8") as handle:
        json.dump({flag: active.get(flag) for flag in FLAGS}, handle)


def deployment_flags(pilot, snapshot="", mode="paused"):
    if os.environ.get("MEDICO_RELEASE_SEM_SQL") == "1":
        require(not pilot and not snapshot and mode in ("paused", "controlado"), "Modo sem SQL incompatível.")
        result = dict(FLAGS, AREA_MEDICA_DOCUMENTOS_ESCOPO="demonstrativos")
        if mode == "controlado":
            result.update(AREA_MEDICA_AUTOMACOES="true", AREA_MEDICA_DOCUMENTOS_AUTO="true",
                          AREA_MEDICA_AUTOMACOES_PILOTOS=PILOTO_DOCUMENTOS,
                          AREA_MEDICA_DOCUMENTOS_PILOTOS=PILOTO_DOCUMENTOS)
        return result
    if not snapshot:
        return flags(pilot)
    saved = json.loads(Path(snapshot).read_text(encoding="utf-8"))
    require(set(saved) == set(FLAGS) and all(value is None or isinstance(value, str) for value in saved.values()),
            "Snapshot de automações inválido.")
    require(not pilot and mode in ("paused", "restore"), "Modo de restauração inválido.")
    return saved if mode == "restore" else {**FLAGS, "AREA_MEDICA_BTG": saved["AREA_MEDICA_BTG"]}


def with_flags(env, configured):
    return {key: value for key, value in {**env, **configured}.items() if key not in configured or value is not None}


def validate_origin(env):
    require(env.get("APP_ENV") == "production" and env.get("APP_URL") == APP_URL
            and env.get("NEXT_PUBLIC_SUPABASE_URL") == DB_URL, "Variáveis de origem de produção divergentes.")
    require(env.get("NEXT_PUBLIC_APP_URL") in (None, "", APP_URL), "URL pública da aplicação divergente.")
    require(all(bool(env.get(key)) for key in (*PUBLIC, "APP_SECRET", "SUPABASE_SERVICE_ROLE_KEY",
                "RESEND_API_KEY", "RESEND_WEBHOOK_SECRET", "RESEND_INBOUND_DOMAIN", "OPENAI_API_KEY",
                "SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD", "TURNSTILE_SECRET_KEY")),
            "O runtime não contém todas as configurações esperadas. Compare nomes e fontes na VPS.")


def render(source, target, image, pilot, snapshot="", mode="paused"):
    if pilot:
        require(image == f"2bsupply-ia-app:{CANDIDATE}", "Piloto exige a imagem candidata.")
    configured = deployment_flags(pilot, snapshot, mode)
    baseline = model(source)
    baseline_env = baseline["services"]["app"]["environment"]
    validate_origin(baseline_env)
    if (configured["AREA_MEDICA_ENCAMINHAMENTO_FISCAL_AUTO"] == "true"
            or configured["AREA_MEDICA_VALIDAR_NOTA_AUTO"] == "true"):
        require(bool(baseline_env.get("AREA_MEDICA_VALIDACAO_FISCAL_TOKEN"))
                and (baseline_env.get("AREA_MEDICA_VALIDACAO_FISCAL_URL") or "").startswith("https://"),
                "A validação e o encaminhamento fiscal dependem do verificador independente configurado.")
    active = current()
    require(all(active.get(k) == v for k, v in baseline_env.items() if k not in FLAGS),
            "O Compose original diverge do ambiente efetivo. Revise a origem das diferenças antes de recriar.")
    source_model = model(source, raw=True)
    for service in source_model.get("services", {}).values():
        for key, value in (service.get("environment") or {}).items():
            if value and re.search(r"SECRET|PASSWORD|PASSWD|TOKEN|API_KEY|ACCESS_KEY|SERVICE_ROLE", key, re.I):
                require(SECRET_REF.fullmatch(value) is not None,
                        "Compose contém variável sensível literal ou fallback não vazio. Revise a referência ao .env.")
    app = source_model["services"]["app"]
    env = app.get("environment") or {}
    app["environment"] = with_flags(env, configured)
    app.pop("build", None)
    app["image"] = image
    app["pull_policy"] = "never"
    with target.open("x", encoding="utf-8") as output:
        # JSON é YAML válido. O modelo bruto conserva env_file e referências ${VAR}.
        json.dump(source_model, output, indent=2, ensure_ascii=False)
        output.write("\n")
    expected = baseline["services"]["app"]
    expected.pop("build", None)
    expected.update(image=image, pull_policy="never", environment=with_flags(baseline_env, configured))
    require(model(target) == baseline, "O Compose renderizado mudou outros valores efetivos. Interrompa e revise.")


def build(source, context, snapshot=""):
    config = model(source)["services"]["app"]
    validate_origin(config["environment"])
    require(config["environment"] == with_flags(config["environment"], deployment_flags("", snapshot)),
            "Build exige o modelo candidato com automações desligadas.")
    env = os.environ.copy()
    for key in PUBLIC:
        env[key] = config["environment"][key]
    args = ["docker", "build", "--label", f"org.opencontainers.image.revision={CANDIDATE}",
            "-t", f"2bsupply-ia-app:{CANDIDATE}"]
    for key in PUBLIC:
        args.extend(("--build-arg", key))
    subprocess.run([*args, context], env=env, check=True)


def checked_runtime(compose, pilot, snapshot="", mode="paused"):
    want = model(compose)["services"]["app"]["environment"]
    active = current()
    validate_origin(active)
    require(all(active.get(k) == v for k, v in want.items()), "Runtime diferente do Compose preparado.")
    require(all(active.get(k) == v for k, v in deployment_flags(pilot, snapshot, mode).items()), "Flags efetivas incorretas.")
    print("Ambiente, integrações e flags efetivas conferidos.")


if __name__ == "__main__":
    try:
        command, *args = sys.argv[1:]
        if command == "render":
            source, target, image, pilot, *options = args
            render(Path(source), Path(target), image, pilot, *options)
        elif command == "build":
            build(*args)
        elif command == "runtime":
            checked_runtime(*args)
        elif command == "snapshot-flags":
            snapshot_flags(*args)
        elif command == "validar-origem":
            validate_origin(current())
        elif command == "validar-piloto-documental":
            active = current()
            validate_origin(active)
            require(os.environ.get("MEDICO_RELEASE_SEM_SQL") == "1", "Modo sem SQL obrigatório.")
            require(all(active.get(key) == value for key, value in deployment_flags("", mode="controlado").items()),
                    "As flags efetivas não correspondem ao piloto exclusivo de demonstrativos.")
        elif command == "compare-flags":
            saved = deployment_flags("", args[0], "restore")
            active = current()
            require(all(active.get(key) == value for key, value in saved.items()),
                    "As flags em execução mudaram desde o backup.")
        elif command == "antes-contador":
            active = current()
            validate_origin(active)
            allowed = {"AREA_MEDICA_AUTOMACOES", "AREA_MEDICA_DOCUMENTOS_AUTO", "AREA_MEDICA_RECEBER_NOTA_CONTADOR"}
            require(all(active.get(key) != "true" for key, value in FLAGS.items() if value == "false" and key not in allowed),
                    "Pause as flags fiscais e financeiras antes de publicar as etapas 3 e 4.")
        elif command == "antes":
            active = current()
            validate_origin(active)
            require(all(active.get(key) != "true" for key in (
                "AREA_MEDICA_DOCUMENTOS_AUTO", "AREA_MEDICA_FATURAMENTO_AUTO",
                "AREA_MEDICA_COBRANCA_AUTO", "AREA_MEDICA_BTG",
            )), "O runtime atual habilita documentos, faturamento, cobrança ou BTG.")
        else:
            raise ValueError("Modo desconhecido.")
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)
    except Exception:
        print("Não foi possível validar a configuração. Detalhes omitidos por segurança.", file=sys.stderr)
        sys.exit(1)
