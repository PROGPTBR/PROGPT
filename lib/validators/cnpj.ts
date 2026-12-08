export function normalizarCnpj(valor: string): string | null {
  const cnpj = valor.trim();
  if (/^[A-Za-z0-9]{12}[0-9]{2}$/.test(cnpj)) return cnpj.toUpperCase();
  if (!/^[A-Za-z0-9]{2}\.[A-Za-z0-9]{3}\.[A-Za-z0-9]{3}\/[A-Za-z0-9]{4}-[0-9]{2}$/.test(cnpj)) return null;
  return cnpj.replace(/[./-]/g, '').toUpperCase();
}

export function formatarCnpj(valor: string): string {
  const cnpj = normalizarCnpj(valor);
  return cnpj ? cnpj.replace(/^(.{2})(.{3})(.{3})(.{4})(.{2})$/, '$1.$2.$3/$4-$5') : valor.trim();
}

function digitoVerificador(base: string) {
  let soma = 0;
  let peso = 2;
  for (let i = base.length - 1; i >= 0; i--) {
    // RFB: usa o código ASCII menos 48. Para os dígitos, o valor é o mesmo
    // do algoritmo numérico anterior.
    soma += (base.charCodeAt(i) - 48) * peso;
    peso = peso === 9 ? 2 : peso + 1;
  }
  const resto = soma % 11;
  return resto < 2 ? 0 : 11 - resto;
}

export function isValidCnpj(valor: string): boolean {
  const cnpj = normalizarCnpj(valor);
  if (!cnpj || /^(\d)\1{13}$/.test(cnpj)) return false;
  return digitoVerificador(cnpj.slice(0, 12)) === Number(cnpj[12])
    && digitoVerificador(cnpj.slice(0, 13)) === Number(cnpj[13]);
}
