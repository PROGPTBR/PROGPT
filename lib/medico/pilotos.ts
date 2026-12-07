const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function medicosPilotos() {
  return [...new Set((process.env.AREA_MEDICA_AUTOMACOES_PILOTOS ?? '').split(',')
    .map((id) => id.trim().toLowerCase()).filter((id) => UUID.test(id)))];
}

export function medicoEhPiloto(userId: string) {
  return medicosPilotos().includes(userId.toLowerCase());
}
