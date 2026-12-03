-- Recepção sem login pode CONSULTAR outros dias; continua só podendo ALTERAR os pacientes de hoje.
drop policy if exists leads_pac_ler_publico on public.leads_paciente;
create policy leads_pac_ler_publico on public.leads_paciente for select to anon
  using (public.leads_passa(unidade_cod, grupo, convenio, especialidade, medico, status_agenda));
