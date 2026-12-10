# Atualização incremental de Agenda e pagamentos

A base de produção é `d4717b42b2a725c04a25e71025e9edcc7831588b`. A única migration desta etapa é `20261209235711_area_medica_pagamentos_e_revisao_agenda.sql`. A migration da Agenda permanece aplicada com seu checksum original. Use o mesmo procedimento de backup, volume criptografado e imagem anterior do [roteiro da Agenda](etapa-agenda.md).

## Permissões de cirurgias

O papel `anon` não tem acesso direto a `public.medico_cirurgias`. O papel `authenticated` tem apenas `SELECT` sob RLS de proprietário. O papel `service_role` tem apenas `SELECT, INSERT, UPDATE, DELETE`. A incremental revoga também grants por coluna e de `PUBLIC`, verifica o resultado efetivo e interrompe a transação se algum privilégio continuar disponível por herança. As demais tabelas são apenas inventariadas pelo [SQL de auditoria](auditar-permissoes.sql). O SQL executado manualmente em produção não consta deste checkout.

No ensaio descartável, as 21 tabelas médicas tinham RLS e nenhuma concedia acesso direto a `anon`. `medico_config` e `medico_hospitais` preservavam escrita do proprietário para `authenticated`. As políticas legadas de `medico_demonstrativos` e `medico_entradas` continuam definidas para `ALL`, com acesso efetivo restrito a `SELECT` para esse papel. Banco, fila, evidências, extratos e alocações permaneciam sem acesso direto de `authenticated`.

```sql
select role, permission,
       has_table_privilege(role, 'public.medico_cirurgias', permission) as permitido
from unnest(array['anon','authenticated','service_role']) as role
cross join unnest(array['SELECT','INSERT','UPDATE','DELETE']) as permission;
```

## Publicação após aprovação

Prepare um novo `RUN` no volume criptografado, configure o `.pgpass` e transfira a versão atual de `ops/producao-medico` conforme o [roteiro da Agenda](etapa-agenda.md). Use o SHA exato de um candidato já revisado no checkout fonte. Execute com o mesmo `RUN` em todas as fases.

```bash
export MEDICO_RELEASE_BASE=d4717b42b2a725c04a25e71025e9edcc7831588b
export MEDICO_RELEASE_SHA='<SHA completo do candidato aprovado>'
OPS=/root/2bsupply-area-medica-release/producao-medico
test "$(git -C /docker/2bsupply-medico-hml rev-parse HEAD)" = "$MEDICO_RELEASE_SHA"
bash "$OPS/operar.sh" conferir "$RUN"
bash "$OPS/operar.sh" backup "$RUN"
bash "$OPS/operar.sh" construir "$RUN"
bash "$OPS/operar.sh" pausar-automacoes "$RUN"
bash "$OPS/operar.sh" migrar "$RUN"
bash "$OPS/operar.sh" trocar "$RUN"
bash "$OPS/disponibilidade.sh" candidato "$RUN"
bash "$OPS/operar.sh" webhooks "$RUN" "$(cat "$RUN/janela-inicio.utc")" "$(date -u +%FT%TZ)"
```

Mantenha as automações médicas pausadas na primeira validação. A atualização mantém os extratos e os períodos já declarados, mas exige confirmar a cobertura da última versão de cada médico. Um novo extrato torna a cobertura anterior inelegível. Registros manuais de pagamento nunca validam cobertura. Antes de voltar a cobrar, confira o extrato mais recente, as alocações pendentes e as notas em contestação. A fase `restaurar-automacoes` restaura somente o snapshot capturado. Com o ambiente atualmente pausado, esse snapshot também mantém o ambiente pausado.

Teste com registros autorizados a reativação, o desfazimento de uma confirmação sem vínculos, o recebimento parcial, a correção e o estorno. Ao encontrar créditos com mesma data e valor, escolha o pagamento manual correspondente ou confirme que o crédito é distinto. O vínculo transfere a alocação para o lançamento bancário na mesma transação e mantém o registro manual no histórico. A identidade do lançamento continua baseada na origem, na conta e no identificador bancário, sem usar data e valor como chave.

A confirmação da versão mais recente registra a declaração do médico sobre o período completo e todos os canais de recebimento. Os lançamentos do arquivo, as datas extremas e os pagamentos manuais não comprovam cobertura contínua. Arquivos repetidos não geram nova versão. Após um estorno, a nota só volta a ser elegível à cobrança com uma conferência posterior ao estorno.

O despacho revalida saldo, contestação e versão do extrato no PostgreSQL. Se a situação mudar antes dessa autorização, o e-mail fica retido. A transação encerra antes de iniciar o SMTP, que pode aceitar a mensagem mesmo se o saldo mudar durante o transporte. O aceite já registrado não pode ser desfeito. Uma resposta ambígua vai para revisão e não é reenviada automaticamente.

## Dívida técnica fora desta etapa

A suíte geral já falha na base `d4717b42` em 23 casos de assinaturas (checkout e webhook Asaas), middleware e chat (voz, EmptyState, Message e MessageList). O teste de `TourHost` também produz uma exceção não tratada ao ler `.catch`. Esses casos são de acompanhamento separado.

## Rollback

Use `bash "$OPS/operar.sh" rollback "$RUN"` e `bash "$OPS/disponibilidade.sh" rollback "$RUN"`. Preserve a incremental para manter pagamentos e estornos registrados. A versão anterior não oferece a interface dos pagamentos manuais e não filtra estornos nos totais da tela Banco. Nesse estado, mantenha automações pausadas e evite usar os totais daquela tela para decidir sobre cobranças.
