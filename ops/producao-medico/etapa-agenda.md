# Atualização incremental da Agenda

A base é `18cdc2b67322eeedd9a2cefbabf546d91b4c15a1`. O único SQL a aplicar é `20261209183001_area_medica_agenda_cirurgias.sql`. A imagem, o ambiente e os segredos continuam sendo os de produção. O checkout de homologação serve exclusivamente para ler o Git.

## Preparação e backup

Após revisão e disponibilização autorizada do candidato, transfira a versão atual do pacote completo a partir do checkout local:

```powershell
$Vps = Read-Host 'Host SSH ou alias da VPS existente'
scp -r .\ops\producao-medico "root@${Vps}:/root/2bsupply-area-medica-release/"
```

Na VPS, prepare um `RUN` novo. Crie o `.pgpass` privado seguindo apenas o bloco de senha do [roteiro base](README.md), sem executar os comandos antigos de release.

```bash
export MEDICO_RELEASE_BASE=18cdc2b67322eeedd9a2cefbabf546d91b4c15a1
export MEDICO_RELEASE_SHA='<SHA completo do candidato aprovado>'
umask 077
OPS=/root/2bsupply-area-medica-release/producao-medico
source "$OPS/volume.sh"
confirmar_volume
RUN="$(mktemp -d "$BACKUP_ROOT/medico-agenda-$(date -u +%Y%m%dT%H%M%SZ).XXXXXX")"
confirmar_run "$RUN"
```

Após criar o `.pgpass`, execute todas as fases com o mesmo `RUN` e as variáveis exportadas acima:

```bash
# Se a tag da base tiver outro nome, informe MEDICO_IMAGEM_BASE com a tag
# anteriormente conferida. A imagem em execução deve ter o mesmo ID.
test "$(git -C /docker/2bsupply-medico-hml rev-parse HEAD)" = "$MEDICO_RELEASE_SHA"
bash "$OPS/operar.sh" conferir "$RUN"
bash "$OPS/disponibilidade.sh" antes "$RUN"
bash "$OPS/operar.sh" backup "$RUN"
bash "$OPS/operar.sh" construir "$RUN"
```

O build termina antes da janela de troca. O backup criptografado inclui dump, Auth, Storage, imagem anterior e configurações. O snapshot guarda apenas valores e presença das flags da Área Médica, incluindo listas de pilotos. `pausar-automacoes` recusa mudanças nas flags ocorridas após o backup.

## Janela de atualização

```bash
bash "$OPS/operar.sh" pausar-automacoes "$RUN"
bash "$OPS/operar.sh" migrar "$RUN"
bash "$OPS/operar.sh" trocar "$RUN"
bash "$OPS/disponibilidade.sh" candidato "$RUN"
```

Se o SQL encontrar uma reserva de agendamento ou um despacho em processamento, a transação interrompe a atualização. Confira o histórico da fila antes de repetir. O pacote não altera a configuração do Nginx. A confirmação de nota deve responder `401` a um POST sem sessão. As demais rotas protegidas devem manter os códigos de bloqueio verificados no smoke test.

Verifique com sessão autorizada que a Agenda, Cirurgias e a Conciliação abrem. Confira a preservação dos procedimentos importados e a separação entre agendadas, realizadas e pendentes de confirmação. Para testes com alteração de estado, use apenas registros autorizados.

## Restaurar automações e reconciliar webhooks

```bash
bash "$OPS/operar.sh" webhooks "$RUN" "$(cat "$RUN/janela-inicio.utc")" "$(date -u +%FT%TZ)"
bash "$OPS/operar.sh" restaurar-automacoes "$RUN"
bash "$OPS/disponibilidade.sh" candidato "$RUN"
```

Antes de restaurar, confira a fila e as entradas recebidas durante a janela. A restauração exige o candidato em execução, passa novamente pelo smoke test e aplica a configuração efetiva anterior, incluindo flags desabilitadas ou ausentes e os mesmos pilotos. Configurações e opt-ins existentes no banco são preservados. O Compose persistente continua fixado à imagem candidata.

## Rollback

```bash
bash "$OPS/operar.sh" rollback "$RUN"
bash "$OPS/disponibilidade.sh" rollback "$RUN"
bash "$OPS/operar.sh" webhooks "$RUN" "$(cat "$RUN/janela-inicio.utc")" "$(date -u +%FT%TZ)"
```

O retorno troca apenas a imagem e mantém as automações pausadas. A migration fica aplicada para preservar o histórico escrito pelo candidato; o rollback não executa SQL reverso. A imagem antiga lê as cirurgias, mas suas rotas antigas de edição direta não passam pelas proteções novas. Considere a Agenda funcionalmente restrita nesse estado e mantenha a pausa até aprovar a correção ou o procedimento de recuperação do banco. Use o snapshot protegido como referência da configuração anterior.
