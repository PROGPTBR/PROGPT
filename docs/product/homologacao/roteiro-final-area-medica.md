# Homologação final da Área Médica

Use somente o checkout candidato baseado em `d8b4cd3`, o host `hml-medico.2bsupply.ia.br` e o Supabase `gghkicxxauppbyrxjhpx`. A preparação local deixa a VPS, os bancos hospedados e o teste de interrupção de lembretes em andamento intactos. Termine e registre esse teste antes de pausar a automação ou cadastrar os dados do novo cenário.

## Comandos para a próxima sessão

No checkout local com Node e dependências instaladas, gere os arquivos em um diretório novo. Informe a data simulada do lançamento bancário, igual ou posterior à data de envio da nota na fixture. Use um arquivo por importação.

```bash
read -r -p 'Data dos lançamentos fictícios (AAAA-MM-DD): ' DATA_FIXTURE
PASTA_FIXTURES="$(mktemp -d)/fixtures"
npx --no-install tsx scripts/gerar-fixtures-homologacao-medica.ts "$PASTA_FIXTURES" "$DATA_FIXTURE"
printf 'Fixtures geradas em %s\n' "$PASTA_FIXTURES"
npm run typecheck
```

Para reproduzir a suíte de integração, use o [Supabase local descartável](bootstrap-supabase.md#reproduzir-localmente-com-supabase-cli-350), com as chaves locais já exportadas naquele roteiro.

```bash
node scripts/testar-bootstrap-area-medica.cjs
npm test -- --reporter=dot tests/lib/medico tests/components/medico tests/api/medico tests/api/email/inbound-routes.test.ts
```

Os arquivos de entrada já existentes são `01_planilha_cirurgias_teste.xlsx` e `02_demonstrativo_novembro_teste.pdf`, em `tests/fixtures/medico`. Para o roteiro hospedado, cadastre o hospital como `HML RAPIDA - Hospital fictício`, use `99.123.456/0000-25` como CNPJ do prestador e `QA.TES.TAB/0000-84` como CNPJ do tomador. Configure contador e hospital com endereços fictícios em `example.test` ou `example.invalid`.

Para o teste de autenticação pelo Resend, primeiro capture a solicitação com endereço fictício. Desative solicitações e lembretes do contador nos hospitais desse piloto antes de cadastrar temporariamente a caixa autorizada que enviará a resposta. Mantenha o hospital com endereço fictício. Registre a evidência do recebimento pelo histórico da aplicação e restaure o endereço fictício do contador antes de rodar novamente a conferência operacional, que recusa endereços entregáveis.

Na próxima sessão, execute os comandos abaixo na VPS **somente quando os scripts do candidato já estiverem no checkout de homologação por um procedimento autorizado**. O relatório consulta o piloto pelo Auth, as flags efetivas, as configurações dos hospitais, o agendamento, as execuções, o histórico, a outbox e o Mailpit. O script exige um único piloto e verifica STARTTLS, autenticação, rede Docker interna, porta SMTP e ausência de relay/forward. O JSON contém metadados da captura e SHA-256 dos anexos, sem seus conteúdos nem credenciais. Guarde-o localmente com permissão restrita. A consulta de detalhes pode marcar mensagens como lidas no Mailpit.

```bash
cd /docker/2bsupply-medico-hml
git status --short --branch
git rev-parse HEAD
umask 077
read -r -p 'UUID do médico fictício autorizado: ' PILOTO
PASTA_RELATORIOS="$(mktemp -d)"
bash scripts/conferir-homologacao-medica.sh "$PILOTO" > "$PASTA_RELATORIOS/antes.json"
```

Para a migration incremental, confirme a identidade da conexão no painel do projeto `gghkicxxauppbyrxjhpx`. Registre a definição atual e os privilégios da RPC antes de aplicar, após autorização. O comando abaixo usa apenas o Session Pooler de homologação e pede a senha no terminal. O parâmetro `PGSSLROOTCERT` deve apontar para a CA confiável já usada nessa conexão.

```bash
read -r -p 'Hostname do Session Pooler de homologação: ' HML_POOLER
read -r -p 'Caminho da CA: ' HML_CA
[[ "$HML_POOLER" =~ ^[a-z0-9.-]+\.pooler\.supabase\.com$ && -r "$HML_CA" ]] || exit 2
unset PGSERVICE PGSERVICEFILE PGPASSWORD PGOPTIONS PGHOSTADDR
export PGHOST="$HML_POOLER" PGPORT=5432 PGDATABASE=postgres PGUSER=postgres.gghkicxxauppbyrxjhpx
export PGSSLMODE=verify-full PGSSLROOTCERT="$HML_CA"
psql -X -W -v ON_ERROR_STOP=1 -c "select pg_get_functiondef('public.confirmar_pedido_nota_medico(uuid,uuid,text)'::regprocedure);"
psql -X -W --single-transaction -v ON_ERROR_STOP=1 -f supabase/migrations/20261209120000_area_medica_timestamp_pedido.sql
psql -X -W -v ON_ERROR_STOP=1 -c "select p.prosecdef, p.proconfig, has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as authenticated, has_function_privilege('service_role', p.oid, 'execute') as service_role from pg_proc p where p.oid = 'public.confirmar_pedido_nota_medico(uuid,uuid,text)'::regprocedure;"
```

O resultado esperado é `prosecdef = false`, `search_path` vazio e permissão à `service_role`. O horário só aparece em confirmações novas. Preserve nulos históricos. Registre a migration no controle operacional de homologação. Se a constraint da migration de CNPJ ainda estiver no formato antigo, aplique primeiro a incremental correspondente do [roteiro de bootstrap](bootstrap-supabase.md#atualizar-um-banco-de-homologação-inicializado-com-91-migrations).

Confirme também que o container roda o candidato autorizado antes de aprovar o bloqueio de lembretes já reservados no ambiente hospedado. A migration corrige o horário por si só. O bloqueio após a reserva depende da versão da aplicação.

Com o piloto pausado **depois de concluir o teste existente**, a prova transacional de vencimento aceita apenas uma nota enviada do hospital com prefixo `HML RAPIDA - `. Ela guarda a data original na sessão, simula os cenários na mesma transação, consulta o saldo, reverte tudo e reconfere as datas. O agendador e outros clientes não veem os valores temporários.

```bash
read -r -p 'UUID do demonstrativo sintético da rodada nova: ' NOTA
bash scripts/simular-vencimentos-homologacao.sh "$PILOTO" "$NOTA"
```

Ao final, com o cadastro fictício restaurado, gere a segunda captura para comparar com a inicial.

```bash
bash scripts/conferir-homologacao-medica.sh "$PILOTO" > "$PASTA_RELATORIOS/depois.json"
printf 'Relatórios em %s\n' "$PASTA_RELATORIOS"
```

## Janela entre 08h e 12h de Brasília

| Horário | Teste | Evidência para aprovação |
|---|---|---|
| 08h–08h30 | Concluir o teste em andamento e guardar a captura. Confirmar branch, projeto, SMTP, piloto e flags. Aplicar a incremental somente depois de autorizado. | Nenhum lembrete após emissão. Pedido novo com `enviado_em` e `nota_pedida_em`. Histórico antigo preservado. |
| 08h30–09h15 | Rodar a suíte local e preparar a rodada sintética separada. Testar prazos e limites no relógio simulado dos testes, com concorrência e isolamento de contas. | Zero antes de D+3. Uma entrega em D+3, nenhuma antes de D+10, uma em D+10 e nenhuma após o limite. Nota emitida e contestação bloqueiam o envio inclusive após a reserva, antes do SMTP. |
| 09h15–10h15 | Exercitar entrada pelo Resend autorizado, remetente, correlação, competência, PDF, XML inválido e divergente. Se houver verificador de testes autorizado, enviar um XML autêntico desse ambiente. | Somente o XML autorizado e correspondente segue automaticamente. PDF e divergências ficam para conferência. Captura contém o SHA-256 do original, prazo no demonstrativo, destinatário, Reply-To e uma entrega. |
| 10h15–11h30 | Em uma nota fictícia de R$ 7.000,00, usar os CSVs de tarifa, R$ 2.000,00 e R$ 5.000,00. Confirmar cobertura bancária, importar e conciliar cada crédito separadamente. Executar os casos de prazo e saldo em paralelo na suíte local. | Ausência de disparo antes da tolerância, com extrato desatualizado ou crédito em aberto. Após a primeira conciliação, saldo R$ 5.000,00. Após a segunda, saldo zero e cobranças interrompidas. |
| 11h30–12h | Repetir o relatório, verificar captura e restaurar os ajustes do cenário. Classificar cada caso como aprovado localmente, aprovado no ambiente hospedado ou pendente de dependência externa. | Conferir cada id da fila com a mensagem capturada e justificar pendências históricas. Desligar as flags de envio da rodada de teste e manter evidências sem conteúdo fiscal. |

## Automação, aprovação humana e critérios de liberação

- O temporizador verifica filas a cada 15 minutos, com primeira checagem cerca de um minuto após iniciar o processo. Cada médico fica elegível novamente depois de 60 minutos. Reduzir apenas o polling não encurta o prazo por médico. Para a próxima sessão, simule dias na suíte local. Depois do teste em andamento, o botão de ativação do piloto separado torna sua próxima execução elegível imediatamente, sujeita ao próximo tick e à reserva no banco. A rota já autenticada de avisos é global e pode executar retenção e recuperação de dados. O roteiro usa o agendador existente com o piloto autorizado e evita uma chamada global adicional.
- Para testar recebimento real, é necessário um domínio Resend com roteamento, webhook, assinatura e conta de teste autorizada. Para testar encaminhamento automático positivo, é necessário prover `AREA_MEDICA_VALIDACAO_FISCAL_URL` e `AREA_MEDICA_VALIDACAO_FISCAL_TOKEN` de um verificador independente autorizado, mais uma NFS-e válida desse ambiente. O backend confere status, chave, hash dos bytes, CNPJs, razão social, datas e valores. As fixtures locais são deliberadamente sem validade e a resposta fiscal positiva existe apenas no mock dos testes.
- A conferência humana já existe em **Demonstrativos**. Confirme a autenticidade no portal emissor ou com o responsável fiscal. Na resposta autenticada do contador, confira o original, a solicitação vinculada, emitente, tomador, competência e valor. O registro manual usa a RPC `confirmar_nota_recebida_medica`, sem produzir a chave de verificação exigida no encaminhamento automático. Depois da conferência, o encaminhamento também pode ser explicitamente manual. Documentos de remetente não autorizado ou sem correlação exigem resolução manual separada antes de qualquer ação.
- Preserve `AREA_MEDICA_FATURAMENTO_AUTO=false` e `AREA_MEDICA_COBRANCA_AUTO=false` fora da rodada autorizada. Na produção, mantenha ambas desligadas até a homologação fiscal independente positiva, a validação de SMTP real com destinatários autorizados e a aprovação financeira das regras de cobertura bancária e contestação. A automação depende também de `AREA_MEDICA_AUTOMACOES`, do piloto e da configuração do hospital. A entrada automática de documentos depende de `AREA_MEDICA_DOCUMENTOS_AUTO` e do opt-in correspondente.
- A autorização de cobrança no banco interrompe dispatches quando a quitação ou alteração do saldo já foi registrada antes dessa autorização. Durante uma transmissão SMTP, um pagamento pode chegar depois do início do despacho. O aceite do servidor é irreversível. A fila registra o aceite e bloqueia próximos envios, e uma recusa temporária só reprograma quando a dívida segue elegível. Se o critério de produção exigir impedir até a entrega que já está em trânsito, esse requisito permanece em aberto.
