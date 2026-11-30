-- Área Médica, tour de primeiro acesso (sub-projeto 120): quando o médico
-- concluiu ou pulou o tour. Vazio = o tour abre sozinho no próximo acesso.
alter table medico_config add column if not exists tour_visto_em timestamptz;
