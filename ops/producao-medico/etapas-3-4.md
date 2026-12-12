# Publicação das etapas 3 e 4 da Área Médica

Este roteiro registra a Etapa 4. Para publicar o candidato atual, use o [roteiro consolidado das etapas 3 a 5](etapa-cobrancas.md).

Base de produção: `7639fadcf590d9e6b962773fd9c3ffd1e51ceabd`. O candidato inclui a Etapa 3 (`68a9cbfee3369e6105bde2f9617f00e5336d9e81`). A diferença de migrations deve estar vazia. Use o [pacote operacional e o volume criptografado existentes](README.md).

## Evidências de produção, somente leitura

Em 12/12/2026, os quatro cadastros ativos tinham razão social, CNPJ e e-mails específicos de notas e finanças em branco. Os 30 dias registrados são o padrão do sistema e não registram o evento que inicia o prazo contratual. Foram conferidos os quatro originais disponíveis em Storage, os três registros históricos de e-mail e os vínculos existentes. Os XLSX de pendências repetem um CNPJ com dígitos verificadores válidos, sem demonstrar que ele é o tomador correspondente a um cadastro. Um PDF cita o Hospital Itaipu sem CNPJ identificável. O outro apresenta um CNPJ composto só por zeros. Nenhuma alteração cadastral foi preparada para execução.

A consulta encontrou 110 execuções do agendador, com último resultado de sucesso às 13h24 de Brasília em 12/12. Havia três e-mails históricos tratados, sem pendências de e-mail, nenhum demonstrativo real cadastrado, nenhuma solicitação na fila do piloto e nenhuma evidência de validação fiscal. O e-mail classificado como autorização em 09/12 não gerou um demonstrativo registrado. Contagens no banco não representam as flags efetivas do container.

Para futuras regularizações, registre por hospital o documento autorizado, o papel de tomador, a unidade, a razão social, o CNPJ, o endereço fiscal autorizado, a regra de autorização, o prazo e seu marco. Se houver conflito, mantenha a pendência. Comprove também que o hospital recebe XML. Encaminhamento automático calcula o vencimento a partir do aceite do SMTP, usando o prazo configurado (padrão de 30 dias) e preservando vencimento já registrado. Hospitais que exigem aceite, protocolo, PDF específico ou outro evento contratual ficam em conferência manual. Aceite SMTP representa envio e não dá baixa nem comprova aceite hospitalar.

## Verificação e troca da imagem

No diretório de produção, defina `OPS` como o pacote da release e `RUN` como uma nova execução no volume criptografado, com CA e `.pgpass` conforme o roteiro-base. Confirme a imagem em execução e os valores efetivos no container sem imprimir segredos. O comando abaixo lista somente flags booleanas e o escopo.

```bash
docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' 2bsupply-ia-app-1 |
  awk -F= '$1 ~ /^AREA_MEDICA_(AUTOMACOES|DOCUMENTOS_AUTO|DOCUMENTOS_ESCOPO|RECEBER_NOTA_CONTADOR|VALIDAR_NOTA_AUTO|PEDIDOS_NOTA_AUTO|LEMBRETES_CONTADOR_AUTO|FATURAMENTO_AUTO|ENCAMINHAMENTO_FISCAL_AUTO|ENCAMINHAMENTO_MANUAL_AUTO|COBRANCA_AUTO|SOLICITAR_DEMONSTRATIVO_AUTO|QUESTIONAR_DIVERGENCIA_AUTO|BTG|AVISOS)$/ {print}'
read -r -p 'SHA completo autorizado: ' MEDICO_RELEASE_SHA
export MEDICO_RELEASE_SHA
export MEDICO_RELEASE_BASE=7639fadcf590d9e6b962773fd9c3ffd1e51ceabd
export MEDICO_IMAGEM_BASE="$(docker inspect --format '{{.Config.Image}}' 2bsupply-ia-app-1)"
git -C /docker/2bsupply-medico-hml rev-parse HEAD
bash "$OPS/operar.sh" conferir "$RUN"
bash "$OPS/disponibilidade.sh" antes "$RUN" | tee "$RUN/smoke-antes.txt"
bash "$OPS/operar.sh" backup "$RUN"
bash "$OPS/operar.sh" construir "$RUN"
# Após autorização para a janela.
bash "$OPS/operar.sh" migrar "$RUN"  # Nesta base, apenas verifica o schema em transação somente leitura.
bash "$OPS/operar.sh" trocar "$RUN"
bash "$OPS/disponibilidade.sh" candidato "$RUN" | tee "$RUN/smoke-candidato.txt"
```

O backup existente verifica dump, TOC, objetos privados, configurações, checksums e a imagem anterior. Comprove a possibilidade de restaurar em projeto descartável se for necessário recuperar dados. A troca inicial pausa as automações, preserva o inbound Resend e mantém o bloqueio Nginx. Compare os webhooks durante a janela conforme o roteiro-base. Depois do smoke, restaure separadamente a operação documental já aprovada no escopo `demonstrativos`, com as duas listas contendo exclusivamente o piloto. O candidato da Etapa 3 preserva a recepção ao manter esse escopo e as flags de pedidos e lembretes desligadas.

## Liberação individual

| Etapa operacional | Flag | Pré-condição |
| --- | --- | --- |
| `documentos` | `AREA_MEDICA_DOCUMENTOS_AUTO` | `AREA_MEDICA_DOCUMENTOS_ESCOPO=demonstrativos`, agendador, opt-in e as duas listas do piloto. |
| `receber-nota` | `AREA_MEDICA_RECEBER_NOTA_CONTADOR` | Contador cadastrado e remetente autenticado, referência inequívoca no cabeçalho e mensagem original aceita. |
| `pedidos` | `AREA_MEDICA_PEDIDOS_NOTA_AUTO` | Recepção correlacionada, `AREA_MEDICA_CONTADOR_A_PARTIR_DE` em UTC, cadastro fiscal comprovado, autorização por hospital e primeiro demonstrativo real integralmente conciliado. |
| `lembretes` | `AREA_MEDICA_LEMBRETES_CONTADOR_AUTO` | Habilitação individual no hospital, pedido aceito pelo SMTP, prazo vencido e nenhuma resposta fiscal em conferência. |
| `validar-nota` | `AREA_MEDICA_VALIDAR_NOTA_AUTO` | Verificador HTTPS independente e credenciais autorizadas, conferência em ambiente autorizado e reconciliação do hash oficial dos bytes originais. Pode operar sem encaminhar. |
| `envio-fiscal` | `AREA_MEDICA_ENCAMINHAMENTO_FISCAL_AUTO` | Evidência independente, revalidação fiscal, endereço explicitamente cadastrado para notas e opt-in documentado do hospital para XML e prazo a partir do envio. |
| `envio-manual` | `AREA_MEDICA_ENCAMINHAMENTO_MANUAL_AUTO` | Conferência manual com autorização explícita e e-mail de notas cadastrado. É independente do envio fiscal. |

Mantenha `AREA_MEDICA_FATURAMENTO_AUTO`, `AREA_MEDICA_COBRANCA_AUTO`, `AREA_MEDICA_SOLICITAR_DEMONSTRATIVO_AUTO`, `AREA_MEDICA_QUESTIONAR_DIVERGENCIA_AUTO`, `AREA_MEDICA_BTG` e `AREA_MEDICA_AVISOS` em `false`. Antes de qualquer envio real, confira o primeiro caso apto, revise o backlog e registre a aprovação separada. Um resultado SMTP ambíguo fica em revisão. Use `MEDICO_ETAPAS_PILOTO=documentos` e o procedimento de `conferir-piloto` e `piloto` do [roteiro fiscal](etapa-fiscal.md) para restaurar apenas o fluxo documental, após a aprovação operacional. Cada chamada recebe a lista completa de etapas para aquele piloto.

## Rollback

Com o bloqueio Nginx ativo, rode `bash "$OPS/operar.sh" rollback "$RUN"` e `bash "$OPS/disponibilidade.sh" rollback "$RUN"`. O rollback restaura a imagem e o Compose preparados no backup com os envios financeiros pausados. Preserve originais, evidências e a fila. Compare os identificadores aceitos pelo SMTP e pelos webhooks antes de reativar. Uma falta de confirmação de entrega não autoriza reenvio automático. Esta release não exige rollback de schema.
