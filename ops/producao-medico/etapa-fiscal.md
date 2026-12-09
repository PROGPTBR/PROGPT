# Atualização e ativação da automação fiscal

A base desta atualização é `6d2561a98eea89407c96a428d80775f05e8dc1cd`. Use o mesmo volume criptografado, clientes em containers, fonte Git e proteção Nginx descritos no [roteiro operacional](README.md). O código e o pacote ainda precisam ser disponibilizados por um procedimento autorizado. O SHA novo deve ser aprovado e estar presente no checkout usado como fonte Git.

## Atualizar com os fluxos financeiros desligados

1. Inicie uma nova execução `RUN` no volume protegido e prepare `.pgpass` conforme o roteiro-base. Confirme no container antigo que os disparos e o processamento de documentos estão suspensos. Caso algum esteja ligado, programe a pausa no Compose de produção dentro da janela aprovada. Confirme a tag da imagem que está efetivamente em uso antes de declarar `MEDICO_IMAGEM_BASE`.
2. Exporte o SHA novo antes de chamar qualquer fase. O pacote confere ancestralidade, exige que a única migration acrescentada seja `20261209183000_area_medica_evidencia_fiscal.sql` e verifica seu hash. As duas incrementais anteriores são pré-requisitos de leitura.

```bash
read -r -p 'SHA completo aprovado do candidato fiscal: ' MEDICO_RELEASE_SHA
export MEDICO_RELEASE_SHA
MEDICO_IMAGEM_BASE="$(docker inspect --format '{{.Config.Image}}' 2bsupply-ia-app-1)"
export MEDICO_IMAGEM_BASE
test "$(git -C /docker/2bsupply-medico-hml rev-parse HEAD)" = "$MEDICO_RELEASE_SHA"
bash "$OPS/operar.sh" conferir "$RUN"
bash "$OPS/disponibilidade.sh" antes "$RUN" | tee "$RUN/smoke-antes.txt"
bash "$OPS/operar.sh" backup "$RUN"
bash "$OPS/operar.sh" construir "$RUN"
# Somente na janela de troca autorizada.
bash "$OPS/operar.sh" migrar "$RUN"
bash "$OPS/operar.sh" trocar "$RUN"
bash "$OPS/disponibilidade.sh" candidato "$RUN" | tee "$RUN/smoke-candidato.txt"
```

Preserve as duas variáveis da release até terminar a reconciliação e o possível rollback. Compare Resend e Asaas pelo procedimento do roteiro-base. Para retorno use `bash "$OPS/operar.sh" rollback "$RUN"` e o smoke em modo `rollback`. Preserve o schema aditivo e a outbox. Confira o estado da fila antes de restaurar qualquer flag.

## Liberar um fluxo por vez para o piloto

O Compose exige a lista completa das etapas que devem ficar ligadas. Para ativar uma combinação, informe os nomes separados por vírgula. Para desligar uma etapa, repita com uma lista sem aquela etapa. O comando `pausar-piloto` desliga todas de uma vez. Faturamento legado por `AREA_MEDICA_FATURAMENTO_AUTO` deixou de controlar esses envios. Cada ação requer o piloto, agendador, SMTP e os destinos já cadastrados. Mantenha BTG e avisos desligados.

| Etapa | Variável | Antes de habilitar |
|---|---|---|
| `documentos` | `AREA_MEDICA_DOCUMENTOS_AUTO` | Revise o backlog e o opt-in da conta. |
| `pedidos` | `AREA_MEDICA_PEDIDOS_NOTA_AUTO` | Autorize pedidos no hospital e valide o destinatário do contador. |
| `lembretes` | `AREA_MEDICA_LEMBRETES_CONTADOR_AUTO` | Autorize lembretes no cadastro do hospital. A preferência nova começa desligada. Confira prazo, intervalo, limite e pedido já registrado na outbox. |
| `envio-manual` | `AREA_MEDICA_ENCAMINHAMENTO_MANUAL_AUTO` | Confira o original e o destino no cadastro. A única ação de vincular e autorizar deixa a nota elegível para a próxima rodada. Com o bloqueio Nginx atual, o POST de confirmação permanece inacessível. A liberação dessa rota para o piloto deve ser autorizada separadamente e preservar a sessão autenticada. |
| `pagamentos` | `AREA_MEDICA_COBRANCA_AUTO` | Importe OFX ou CSV, valide cobertura até a véspera, confirme-a nas últimas 24 horas e concilie créditos. Exercite parcial, quitação e contestação antes de qualquer envio real autorizado. |
| `demonstrativos` | `AREA_MEDICA_SOLICITAR_DEMONSTRATIVO_AUTO` | Valide canais e intervalos. É uma solicitação de documento. |
| `divergencias` | `AREA_MEDICA_QUESTIONAR_DIVERGENCIA_AUTO` | Autorize perguntas sobre diferenças entre demonstrativo e procedimentos. |
| `envio-fiscal` | `AREA_MEDICA_ENCAMINHAMENTO_FISCAL_AUTO` | Mantenha desligada nesta etapa. Requer verificador HTTPS e teste autorizado com uma NFS-e autêntica. |

```bash
PILOTO=2a81defc-63a7-4dd1-bd03-8024975d6bcc
MEDICO_ETAPAS_PILOTO=pedidos bash "$OPS/operar.sh" conferir-piloto "$RUN" "$PILOTO"
# Exemplo para liberar apenas pedidos. Some documentos à lista se estiver autorizado a mantê-los ativos.
MEDICO_ETAPAS_PILOTO=pedidos APROVAR_PILOTO_FINANCEIRO="$PILOTO" bash "$OPS/operar.sh" piloto "$RUN" "$PILOTO"
# Após verificar a primeira etapa e aprovar os lembretes.
MEDICO_ETAPAS_PILOTO=pedidos,lembretes APROVAR_PILOTO_FINANCEIRO="$PILOTO" bash "$OPS/operar.sh" piloto "$RUN" "$PILOTO"
# Após aprovação separada para o fluxo manual.
MEDICO_ETAPAS_PILOTO=pedidos,lembretes,envio-manual APROVAR_PILOTO_FINANCEIRO="$PILOTO" bash "$OPS/operar.sh" piloto "$RUN" "$PILOTO"
bash "$OPS/operar.sh" pausar-piloto "$RUN"
```

O histórico diferencia verificações internas de e-mails aceitos pelo SMTP. O vencimento começa a contar da confirmação de envio conforme o prazo do hospital, preservando um vencimento previamente registrado. Cobrança de saldo usa a RPC existente de autorização final e o saldo conciliado. Um pagamento registrado depois que o SMTP já iniciou pode chegar tarde para interromper aquela transmissão. Preserve os registros e a revisão para os casos de entrega incerta.

## Contrato para futura conexão fiscal

O verificador recebe apenas a chave via POST HTTPS e Bearer token em `AREA_MEDICA_VALIDACAO_FISCAL_URL` e `AREA_MEDICA_VALIDACAO_FISCAL_TOKEN`. Deve consultar fonte oficial autorizada e retornar `chave`, `sha256` dos bytes oficiais sem normalizar, `situacao`, `ambiente: "producao"`, `consultadaEm` (data e hora ISO 8601 da consulta real), CNPJs, razão social do tomador, número, data da emissão e valores em centavos. O status aceito para vínculo e envio é `autorizada`. A consulta perde validade após 120 segundos. A situação deve incluir os eventos fiscais, inclusive cancelamento ou substituição. O SHA da caixa de entrada é comparado com o SHA oficial, e a evidência guarda o documento, demonstrativo, tipo de conferência e a fonte sem credenciais. Chaves 1.01 numéricas e 1.02 alfanuméricas seguem o XSD do Sistema Nacional. [Documentação oficial da NFS-e](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual/)

PDF, XML municipal incompatível, resposta desatualizada, original divergente e notas previamente vinculadas sem evidência independente permanecem para conferência. Na modalidade manual, confira a autenticidade no portal emissor, selecione o anexo e autorize explicitamente o endereço exibido. Alterar o destino ou os dados da nota após a autorização retém o envio. O médico ainda pode usar o envio manual explícito existente após rever os dados.
