# Prova isolada do verificador NFS-e

Execute na raiz do checkout.

```sh
npm test -- tests/lib/medico/poc-nfse.test.ts tests/lib/medico/validacao-fiscal.test.ts
```

Os testes usam respostas simuladas. O adaptador separado da aplicação limita a descompactação, confere a chave dentro do XML, calcula o SHA-256 dos bytes recuperados e exige uma consulta de eventos completa. A resposta tem sempre ambiente `restrito`. A aplicação recusa essa evidência em um fluxo real. O transporte HTTPS deste diretório está limitado aos domínios oficiais de Produção Restrita, usa TLS com validação do servidor e aceita um certificado cliente em memória. Não há listener, comando de emissão ou ligação com a fila de e-mails.

## Prova real após autorização

1. Obter uma identidade de teste participante de uma NFS-e de Produção Restrita e um A1 autorizado para essa identidade. Para representação, confirmar a procuração e o acesso efetivo em cada endpoint. Guardar o PFX e a passphrase fora do Git e fora das variáveis de produção. A prova não exige o certificado pessoal do médico.
2. Fixar a versão do Swagger de contribuintes no ambiente restrito. Conferir os caminhos de consulta por chave e de eventos antes de executar o transporte. SEFIN é a primeira opção para uma nota emitida pelo sistema nacional. No ADN, usar a consulta de eventos por chave e, se autorizado e aplicável à nota, a distribuição do XML por NSU. Não tratar falta de acesso ou 404 como ausência comprovada de eventos.
3. Com notas **de teste**, confirmar o envelope de cada endpoint, inclusive como identifica a chave, o ambiente, o XML e a coleção completa de eventos. Implementar e testar o tradutor desse envelope para `FonteRestrita`. Extrair os dados fiscais do XML oficial, incluindo número, data, emitente, tomador, bruto e líquido. Usar os eventos oficiais e a situação vigente para distinguir nota autorizada, cancelada e substituída. Respostas parciais, eventos ambíguos ou desconhecidos e incompatibilidades de versão exigem conferência.
4. Comparar o SHA-256 do XML baixado no emissor de teste com o do XML recuperado pela API. Comparar os bytes descompactados, preservando encoding, BOM e finais de linha. Repetir com nota cancelada e substituída, certificado sem permissão, XML alterado e indisponibilidade de uma das consultas. Incluir chaves numéricas e alfanuméricas conforme a versão testada.
5. Após o aceite em ambiente restrito, aprovar separadamente a eventual operação. O serviço privado precisará de HTTPS, segredo de autenticação entre serviços, credencial cliente protegida, logs sem chaves ou documentos e evidência recente das fontes. O aplicativo usa `AREA_MEDICA_VALIDACAO_FISCAL_URL` e `AREA_MEDICA_VALIDACAO_FISCAL_TOKEN`. As flags de recebimento, validação e envio são independentes. O ensaio deste diretório não serve como endpoint para essas variáveis.

O tradutor dos envelopes reais e a equivalência byte a byte da fonte oficial ainda precisam dessa prova. Referências [Documentação atual](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual) e [APIs de Produção Restrita](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao).
