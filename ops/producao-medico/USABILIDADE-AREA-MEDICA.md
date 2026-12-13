# Operação da Área Médica

## Conferência fiscal e envio feito por fora

Em **Demonstrativos e notas**, abra o original e consulte a chave ou código na [fonte oficial](https://www.gov.br/pt-br/servicos/consultar-nota-fiscal-de-servico-eletronica) ou na prefeitura emissora. Confira emitente, tomador, número, data, valores e situação. Registre número, data e líquido e anexe o original. Quando a nota recebida tiver correlação segura com um pedido, **Vincular nota após conferência** registra a conferência manual e vincula o hash do original. Esse vínculo funciona com a flag de encaminhamento desativada e sem verificador externo.

Se houver autorização externa, envie o original para o endereço institucional de notas e use **Já enviei a nota** no dia do envio. O botão grava a data corrente em Brasília para acompanhamento. Ele não grava prova de entrega, data retroativa nem evento de SMTP. O pagamento pode ser acompanhado na nota e registrado na aba **Banco**, que preserva o histórico de créditos. O cálculo previsto a partir do cadastro do hospital deve ser distinguido do vencimento contratual confirmado.

Para permitir declarar uma data histórica com rastreabilidade, a evolução indicada é uma operação própria, com registro imutável de autor, data declarada, instante de registro, nota, destinatário confirmado e evidência privada de envio, como mensagem original com cabeçalhos do canal institucional ou protocolo verificável. A data deve ser limitada entre emissão e hoje em Brasília. Correções devem acrescentar novos eventos auditáveis. O registro externo deve permanecer distinto da confirmação pelo SMTP interno. A cobrança automática atualmente exige uma evidência fiscal, envio interno bem-sucedido e confirmação contratual por nota. Aceitar evidência externa para cobrança exigirá critérios aprovados, vínculo com a versão do documento, verificação independente do destinatário e novos testes das travas de despacho. A alteração de data e a aceitação de evidência externa ficaram fora desta entrega.

## WhatsApp

A cobrança do paciente por WhatsApp foi removida da interface e bloqueada no servidor. O endpoint de conexão não chama mais a Evolution. O webhook legado responde às entregas antigas sem ler conteúdo ou criar entradas. O histórico já registrado é preservado. O painel administrativo envia credenciais de acesso só por e-mail.

Uma futura ativação institucional exige cadastro e verificação dos contatos autorizados pelo médico, registro do consentimento e revogação, preferências do destinatário, modelos de mensagem sem dados clínicos ou anexos e registro de atividade. Os lembretes de agenda existentes merecem revisão antes dessa ativação, pois a versão enviada por e-mail pode conter detalhes de procedimentos. Hospitais e contadores seguem exclusivamente por e-mail.

## Futuro crescimento do volume de 20 GiB para 32 GiB

Este roteiro exige aprovação administrativa e uma janela separada. Nenhum comando de alteração deve ser executado antes do ensaio de recuperação.

1. Identificar o custodiante da passphrase e confirmar a credencial no cofre por canal seguro. A disponibilidade do mapeamento atual não comprova que o desbloqueio poderá ser repetido. Se a credencial não for encontrada, manter o volume aberto e obter aprovação para uma cópia de recuperação em outro destino criptografado.
2. Confirmar com `mountpoint -q /mnt/2bsupply-backup`, `findmnt --target /mnt/2bsupply-backup`, `lsblk -f` e `losetup -l` que o filesystem é ext4, o mapeamento é `/dev/mapper/2bsupply_backup` e qual arquivo sustenta o loop. Conferir espaço livre na raiz e no volume, incluindo imagem Docker de rollback, dump, objetos e margem de build.
3. Com as gravações de backup suspensas, obter cópia consistente do contêiner cifrado e backup separado do cabeçalho com `cryptsetup luksHeaderBackup`. Proteger o cabeçalho e registrar checksums em armazenamento autorizado. Testar a passphrase na cópia com `cryptsetup open --test-passphrase` em prompt seguro. Abrir a cópia como somente leitura com nome de mapeamento exclusivo e montar a cópia ext4 com `ro,noload`. Ensaiar a restauração isolada do banco/Auth, dos objetos privados do Storage e da imagem Docker. O dump não inclui os bytes armazenados em buckets.
4. Ensaiar o crescimento de todas as camadas na cópia antes da operação real. Após aprovação, reservar espaço para o crescimento do arquivo, ampliar o contêiner de 20 para 32 GiB, atualizar o loop com `losetup --set-capacity`, ampliar o mapeamento com `cryptsetup resize` e então o ext4 com `resize2fs`. Conferir o tamanho efetivo após cada comando e parar se algum resultado divergir. Validar `findmnt`, `df -h` e os manifestos antes de reativar as gravações.
5. Conservar os dois backups verificados mais recentes, os pontos de rollback de janelas abertas e uma cópia criptografada independente conforme os objetivos de recuperação aprovados. Para outra publicação de porte semelhante, usar 10 GB livres como meta inicial e recalcular conforme o tamanho real. Nenhuma exclusão é autorizada por este roteiro.

[Backup de cabeçalho LUKS](https://man7.org/linux/man-pages/man8/cryptsetup-luksHeaderBackup.8.html) · [Redimensionamento LUKS](https://man7.org/linux/man-pages/man8/cryptsetup-resize.8.html) · [Redimensionamento ext4](https://man7.org/linux/man-pages/man8/resize2fs.8.html) · [Backups Supabase](https://supabase.com/docs/guides/platform/backups)
