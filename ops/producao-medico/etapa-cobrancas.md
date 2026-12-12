# Publicação consolidada das etapas 3 a 5

Base esperada `7639fadcf590d9e6b962773fd9c3ffd1e51ceabd`. As etapas 3 e 4 permanecem no histórico em `1a16456450ccc37a04e586a4771b90354cf9234a`. Consulte as [configurações do contador e do verificador fiscal](etapas-3-4.md) e a [infraestrutura de backup e retorno](README.md).

## Autorização histórica

A entrada `b69d8d89-abc3-4489-ab7f-c6c56d98083f`, recebida em 09/12/2026 às 12h07 de Brasília, foi classificada como autorização. A leitura identificou três procedimentos do Hospital Itaipu, total autorizado de R$ 7.000,00. O remetente foi autenticado e o sistema registrou que ele não estava autorizado para aquele hospital ou médico. Houve uma tentativa, a entrada foi marcada como tratada às 13h46 e ficou sem reserva ou demonstrativo vinculado. O histórico registra atenção em E-mails dos hospitais e Anexos e demonstrativos naquela janela. O remetente segue fora da lista atual.

A leitura do PDF original em memória reproduziu a classificação, os três procedimentos e o total. A consulta não alterou o original nem a entrada. Se a administração confirmar a origem e houver necessidade de usar o documento histórico, confira e vincule o original manualmente no fluxo documental autorizado. Mantenha o corte do contador, sem reabrir a fila histórica. As flags efetivas na data de recebimento não puderam ser recuperadas dessa auditoria.

## Antes da janela

1. Confirme o SHA implantado e as flags efetivas no container pela operação de infraestrutura, sem imprimir segredos. A leitura do banco não substitui essa conferência.
2. Transfira o pacote do candidato. Prepare `OPS`, `RUN`, CA, `.pgpass` e volume criptografado conforme o roteiro-base. Use o checkout Git como fonte, com o objeto do candidato e a configuração exclusivamente de produção.
3. Verifique backup de Postgres, Auth e Storage, imagem em execução, Compose, `.env`, inventário e checksums. Confirme a possibilidade de restauração em ambiente separado.
4. Prepare a imagem por SHA e valide o smoke inicial. Preserve Resend, Asaas, o bloqueio do Nginx e os segredos atuais.

```bash
read -r -p 'SHA completo aprovado: ' MEDICO_RELEASE_SHA
export MEDICO_RELEASE_SHA
export MEDICO_RELEASE_BASE=7639fadcf590d9e6b962773fd9c3ffd1e51ceabd
export MEDICO_IMAGEM_BASE="$(docker inspect --format '{{.Config.Image}}' 2bsupply-ia-app-1)"
docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$MEDICO_IMAGEM_BASE"
docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' 2bsupply-ia-app-1 |
  awk -F= '$1 ~ /^AREA_MEDICA_(AUTOMACOES|DOCUMENTOS_AUTO|DOCUMENTOS_ESCOPO|RECEBER_NOTA_CONTADOR|VALIDAR_NOTA_AUTO|PEDIDOS_NOTA_AUTO|LEMBRETES_CONTADOR_AUTO|FATURAMENTO_AUTO|ENCAMINHAMENTO_FISCAL_AUTO|ENCAMINHAMENTO_MANUAL_AUTO|COBRANCA_AUTO|SOLICITAR_DEMONSTRATIVO_AUTO|QUESTIONAR_DIVERGENCIA_AUTO|BTG|AVISOS)$/ {print}'
test "$(git -C /docker/2bsupply-medico-hml rev-parse HEAD)" = "$MEDICO_RELEASE_SHA"
bash "$OPS/operar.sh" conferir "$RUN"
bash "$OPS/disponibilidade.sh" antes "$RUN" | tee "$RUN/smoke-antes.txt"
bash "$OPS/operar.sh" backup "$RUN"
bash "$OPS/operar.sh" construir "$RUN"
# Somente na janela aprovada.
bash "$OPS/operar.sh" pausar-automacoes "$RUN"
bash "$OPS/operar.sh" migrar "$RUN"
bash "$OPS/operar.sh" trocar "$RUN"
bash "$OPS/disponibilidade.sh" candidato "$RUN" | tee "$RUN/smoke-candidato.txt"
```

A única migration autorizada é `20261212165340_area_medica_cobrancas_conferidas.sql`. A aplicação é transacional e aborta se houver reservas ativas. As novas colunas começam sem confirmações e as duas funções de despacho passam a exigir as evidências da Etapa 5. Alterar o mês ou o dia do prazo sem atualizar a fonte invalida a confirmação anterior. Verifique a fila e os webhooks no intervalo da troca. Após o smoke e a autorização operacional, `bash "$OPS/operar.sh" restaurar-automacoes "$RUN"` restaura as flags originais conferidas, mantendo os envios financeiros desligados. Não restaure um snapshot de outro candidato.

## Liberação posterior, sem BTG

| Etapa | Flag | Pré-requisitos para o hospital |
|---|---|---|
| `demonstrativos` | `AREA_MEDICA_SOLICITAR_DEMONSTRATIVO_AUTO` | Autorize o hospital, cadastre endereço de cobrança ou financeiro e confirme o mês, o dia e a fonte do prazo. Respostas e originais pendentes retêm novas solicitações. |
| `divergencias` | `AREA_MEDICA_QUESTIONAR_DIVERGENCIA_AUTO` | Autorize o hospital e confira a diferença, glosa, autorização parcial ou procedimento não reconhecido. Registre categoria e fonte no demonstrativo. Uma nova versão ou alteração do contexto exige nova conferência. |
| `pagamentos` | `AREA_MEDICA_COBRANCA_AUTO` | Confirme a nota fiscal e seu encaminhamento registrado, o marco contratual, sua data, a fonte e o vencimento. Revise extrato, créditos e saldo residual. Pagamentos manuais atualizam o saldo individual. O período bancário exige conferência separada. |

Mantenha `AREA_MEDICA_BTG=false`, `AREA_MEDICA_AVISOS=false`, o faturamento legado desligado e todos os fluxos externos desligados na publicação. A conferência individual no banco e a aprovação administrativa precedem cada liberação. `MEDICO_ETAPAS_PILOTO` contém a lista integral de etapas permitidas naquele momento. O comando `piloto` exige a aprovação ordinária e, para uma etapa de cobrança, `APROVAR_COBRANCAS_HOSPITALARES` com o mesmo UUID do piloto. `pausar-piloto` desliga os disparos. Alterações de flags ou pausa são verificadas antes do SMTP, inclusive em reservas existentes.

Na aba Banco, use **Registrar pagamento recebido** para pagamentos integrais ou parciais. A associação OFX/CSV pode usar vários créditos. Coincidências de data e valor seguem para conferência. Uma resposta autenticada ou um comprovante suspende novos contatos aplicáveis e segue para revisão, sem liquidar a nota automaticamente. O sistema pode registrar envio aceito pelo SMTP mesmo se o saldo mudar durante o transporte. Resultados ambíguos exigem reconciliação com o provedor antes de qualquer reenvio.

## Retorno

Com o bloqueio do Nginx ativo, execute `bash "$OPS/operar.sh" rollback "$RUN"` e depois `bash "$OPS/disponibilidade.sh" rollback "$RUN"`. O retorno restaura a imagem anterior e o Compose preparado com os disparos pausados. Preserve a migration aditiva, originais, alocações, fila e históricos. A versão anterior não deve operar com envios financeiros habilitados. Se for necessário recuperar dados, primeiro ensaie a restauração do dump e dos objetos em ambiente separado.
