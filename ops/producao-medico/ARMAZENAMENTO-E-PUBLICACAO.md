# Recuperação do volume de backups e publicação

## Recuperar a credencial atual

1. Designar o custodiante e um substituto. Procurar a passphrase no cofre administrativo e nos registros protegidos da criação do LUKS2. Conferir metadados de mecanismos de desbloqueio por descritor ou referência, sem imprimir conteúdo de arquivos de chave. Manter o volume montado enquanto a capacidade de recuperação estiver em aberto.
2. Confirmar que o alvo é o ext4 montado em `/mnt/2bsupply-backup`, que a origem é `/dev/mapper/2bsupply_backup` e que a imagem LUKS2 e seu loop correspondem ao mapeamento. Usar `mountpoint`, `findmnt`, `cryptsetup status`, `losetup -j` e `df -B1`. Nunca usar `dmsetup --showkeys`, extrair chaves do kernel ou registrar a passphrase em linha de comando, log, variável de ambiente, Git ou chat.
3. Com o custodiante presente, validar a credencial no prompt privado com `cryptsetup open --type luks2 --test-passphrase <dispositivo-conferido>`. Esse teste checa a credencial sem criar mapeamento. A confirmação exige sucesso no teste, seguido do ensaio de recuperação numa cópia.
4. Após autorização para copiar, suspender apenas os gravadores de backup, sincronizar as gravações e criar uma cópia estável da imagem cifrada. Usar destino autorizado com reserva de espaço, permissões privadas e, quando disponível, snapshot consistente. Guardar o cabeçalho LUKS2 em um cofre cifrado separado das credenciais. Gerar e comparar os SHA-256. Reabrir a cópia em ambiente isolado, com mapeamento próprio e somente leitura. Montar ext4 com `ro,noload`, verificar os manifestos e ensaiar a restauração de PostgreSQL/Auth, arquivos de Storage e imagem de rollback.

## Ensaiar 20 GiB → 32 GiB

Usar apenas a cópia de trabalho, mantendo uma cópia de recuperação intacta. Confirmar arquivo, loop, nome do mapeamento, tipo de filesystem e tamanho por camada. Ampliar o arquivo da cópia para 32 GiB, atualizar o loop com `losetup --set-capacity` e ampliar o dispositivo lógico com `cryptsetup resize`. Com o ext4 da **cópia** desmontado, executar `e2fsck -f -p` no mapeamento da cópia. Prosseguir com `resize2fs` se o código de saída for 0 ou 1. Verificar `blockdev --getsize64`, `findmnt`, `df -B1` e os checksums após a ampliação e depois de fechar e reabrir **a cópia** com a credencial do cofre. A ampliação real depende dos resultados desse ensaio e de autorização específica.

Em 15/12/2026, o ensaio com uma imagem sintética verificou a credencial de teste, o backup do cabeçalho, a ampliação da cópia e a reabertura somente leitura com o mesmo SHA-256 do arquivo. O ext4 passou de 20.940.668.928 para 33.619.247.104 bytes. A recuperação da credencial e a restauração de uma cópia dos backups reais seguem pendentes.

## Se a credencial não for recuperada

1. Manter o volume original montado e preservar todos os arquivos e pontos de recuperação. Preparar uma imagem nova de **32 GiB** com caminho, UUID, mapeamento e ponto de montagem distintos. Confirmar espaço para ambos os volumes, a cópia de verificação, o próximo backup e a imagem Docker de rollback.
2. Provisionar LUKS2 e ext4 somente na imagem nova. Usar uma passphrase aleatória longa gerada e guardada no cofre autorizado, com acesso para dois custodientes designados e trilha de auditoria. Guardar um segundo método de recuperação, em keyslot separado com custódia independente. Testar ambos em sessão controlada. Fazer backup do cabeçalho após configurar os keyslots e cifrá-lo separadamente. Evitar armazenar a única credencial no host junto da imagem.
3. Copiar os arquivos do filesystem atual diretamente para o filesystem novo, com ambos os volumes identificados e montados. Fazer a sincronização inicial e depois uma passagem final com os gravadores pausados. Usar `rsync -aHAX --numeric-ids` como base, sem opções de remoção. Validar conjunto de caminhos, tamanhos, checksums, permissões, manifestos e restore isolado. Nenhum arquivo deve passar por destino em texto claro fora dos dois volumes.
4. Fechar e reabrir **somente o novo volume**, validar leitura pelo destinatário de operação e repetir o restore. Após aceite, atualizar a configuração persistente do job por UUID e conferir que o job falha se o destino correto não estiver montado. Manter o volume original montado e os backups íntegros durante a transição. Qualquer ação posterior sobre o original exige autorização própria.

## Checklist para publicação

- [ ] Confirmar o SHA remoto de `homologacao-area-medica` e revisar os arquivos do commit. O bootstrap atualizado serve a ambientes vazios. Produção existente dispensa aplicação de SQL para esta entrega.
- [ ] Confirmar o desbloqueio e a restauração, ou aprovar e verificar o volume substituto. Criar um novo ponto de recuperação com dump do banco/Auth, bytes de Storage e imagem de rollback e validar os manifestos.
- [ ] Conferir em tela autenticada autorizada o checklist e os atalhos de Cadastros e os estados de Integrações. Usar dados fictícios somente em ambiente isolado. Manter disparos financeiros, BTG e WhatsApp desativados.
- [ ] Com autorização de publicação, construir pelo SHA exato e preservar a imagem anterior. Após a troca, conferir saúde, login, leitura e isolamento da Área Médica, agendador do piloto, recebimento de demonstrativos e ausência de envios externos.
- [ ] Para reverter, repor a imagem anterior e o Compose verificado. Mudanças de produção e descarte de backups exigem um procedimento separado.

## Executar a publicação sem SQL

O pacote operacional e a imagem têm revisões independentes. Execute os scripts da revisão operacional revisada. Mantenha o checkout de build em `ad7ba74bbf9c9d0a7c8a3121aeac4ad680d4472e` e confirme a base `85abce01e9496c37d0d183b26d3281925c4dabfc`. O modo sem SQL exige a diferença vazia em `supabase/migrations` e bloqueia as fases de migração.

Depois de aprovar a recuperação do armazenamento, selecione o volume. Para o substituto, use `/mnt/2bsupply-backup-v2` com `/dev/mapper/2bsupply_backup_v2` e exporte `MEDICO_BACKUP_UUID_V2` com o UUID previamente conferido. O script valida o UUID e o mapeamento a cada fase. Para o volume original, deixe essa variável ausente.

```bash
export MEDICO_RELEASE_SEM_SQL=1
# OPS aponta para os scripts da revisão operacional revisada.
# RUN é o diretório 700, exclusivo desta execução, no volume aprovado.
# Prepare RUN/.pgpass com modo 600 usando uma fonte protegida.
bash "$OPS/operar.sh" conferir "$RUN"
bash "$OPS/operar.sh" backup "$RUN"
bash "$OPS/disponibilidade.sh" antes "$RUN"
bash "$OPS/operar.sh" construir "$RUN"
```

Para o ensaio de restauração, use PostgreSQL e Storage isolados, sem acesso às integrações externas de produção. Restaure o dump em uma instância compatível com as extensões, papéis e esquemas Supabase. Confira registros de Auth e metadados de Storage por contagens e compare caminhos e SHA-256 dos objetos restaurados. Valide separadamente a carga do tar da imagem de rollback e o ID da imagem. Registre o SHA-256 de `backup.sha256` somente após o ensaio. Faça o aceite do candidato autenticado em ambiente autorizado, com as automações de envio desativadas.

Na janela aprovada, exporte `APROVAR_JANELA_SHA` e `ACEITE_AUTENTICADO_SHA` com o SHA do candidato e `RESTORE_MANIFESTO_SHA256` com o hash do manifesto efetivamente ensaiado. Execute `bash "$OPS/operar.sh" trocar "$RUN"`. Essa fase verifica o Compose, troca somente o serviço app e exige HTTP 200 no healthcheck. Em caso de falha, execute `bash "$OPS/operar.sh" rollback "$RUN"` e confira a disponibilidade. Ambos os modelos mantêm o piloto exclusivo de demonstrativos e as flags de envio, BTG e avisos desativadas.

[Teste de credencial](https://man7.org/linux/man-pages/man8/cryptsetup-open.8.html) · [Backup do cabeçalho](https://man7.org/linux/man-pages/man8/cryptsetup-luksHeaderBackup.8.html) · [Crescimento LUKS](https://man7.org/linux/man-pages/man8/cryptsetup-resize.8.html) · [Crescimento ext4](https://man7.org/linux/man-pages/man8/resize2fs.8.html)
