# Compartilhado pelas etapas que escrevem arquivos de operação.
BACKUP_ROOT=/mnt/2bsupply-backup
BACKUP_DEVICE=/dev/mapper/2bsupply_backup
if [[ -n "${MEDICO_BACKUP_UUID_V2:-}" ]]; then
  BACKUP_ROOT=/mnt/2bsupply-backup-v2
  BACKUP_DEVICE=/dev/mapper/2bsupply_backup_v2
fi

confirmar_volume() {
  local origem
  mountpoint -q -- "$BACKUP_ROOT" || { echo 'Volume de backup não está montado.' >&2; return 1; }
  origem="$(findmnt -n -o SOURCE --mountpoint "$BACKUP_ROOT")" || return 1
  if ! [[ -b "$BACKUP_DEVICE" && "$(lsblk -dnro TYPE "$BACKUP_DEVICE")" == crypt &&
          "$(realpath -e -- "$origem")" == "$(realpath -e -- "$BACKUP_DEVICE")" &&
          "$(findmnt -rn -o MAJ:MIN --mountpoint "$BACKUP_ROOT")" == "$(lsblk -dnro MAJ:MIN "$BACKUP_DEVICE")" ]]; then
    echo 'O volume não corresponde ao dispositivo criptografado esperado.' >&2
    return 1
  fi
  if [[ -n "${MEDICO_BACKUP_UUID_V2:-}" ]]; then
    local dispositivo uuid
    dispositivo="$(cryptsetup status "$BACKUP_DEVICE" | awk '$1 == "device:" {print $2}')"
    [[ -b "$dispositivo" ]] || return 1
    uuid="$(cryptsetup luksUUID "$dispositivo")"
    [[ "$uuid" == "$MEDICO_BACKUP_UUID_V2" ]] || { echo 'UUID LUKS diferente do aprovado.' >&2; return 1; }
  fi
}

confirmar_run() {
  confirmar_volume || return 1
  if ! [[ "$1" == "$BACKUP_ROOT/"* && "$(realpath -e -- "$1")" == "$1" && -d "$1" && -O "$1" &&
          "$(stat -c '%a' -- "$1")" == 700 && "$(findmnt -n -o TARGET --target "$1")" == "$BACKUP_ROOT" ]]; then
    echo 'RUN deve ser privado (700), resolvido e estar diretamente no filesystem criptografado.' >&2
    return 1
  fi
}
