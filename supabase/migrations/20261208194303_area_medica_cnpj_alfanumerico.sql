-- A Receita mantém os dois dígitos verificadores e admite letras na base.
-- O cadastro guarda o valor canônico. A alteração preserva os valores legados.
alter table public.medico_hospitais
  drop constraint medico_hospitais_cnpj_check,
  add constraint medico_hospitais_cnpj_check
    check (cnpj = '' or cnpj collate "C" ~ '^[A-Z0-9]{12}[0-9]{2}$');
