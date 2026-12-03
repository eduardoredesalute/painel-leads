-- PAINEL DE LEADS DA RECEPÇÃO (pós-consulta) — mesmo formato do Painel de Faturamento
-- Sem login: escolhe a unidade e vê/preenche só os pacientes de HOJE que passam nos parâmetros.
-- Admin (Supabase Auth + leads_usuarios.admin): sobe listagem, escolhe parâmetros, vê painel e estatísticas.

-- ---------- admins ----------
create table if not exists public.leads_usuarios(
  email text primary key,
  nome text,
  admin boolean not null default false
);
alter table public.leads_usuarios enable row level security;
insert into public.leads_usuarios(email,nome,admin) values
  ('eduardo.redesalute@gmail.com','Eduardo',true),
  ('eduardo.mezetti@clinicasalute.com.br','Eduardo Mezetti',true)
on conflict (email) do update set admin = true;

create or replace function public.leads_eh_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.leads_usuarios
                 where lower(email) = lower(auth.jwt() ->> 'email') and admin);
$$;

create policy leads_usuarios_ler on public.leads_usuarios for select to authenticated
  using (public.leads_eh_admin() or lower(email) = lower(auth.jwt() ->> 'email'));
create policy leads_usuarios_admin on public.leads_usuarios for all to authenticated
  using (public.leads_eh_admin()) with check (public.leads_eh_admin());

create or replace function public.leads_hoje() returns date
language sql stable as $$ select (now() at time zone 'America/Sao_Paulo')::date $$;

-- ---------- parâmetros (o que conta como lead) ----------
create table if not exists public.leads_parametro(
  categoria text not null check (categoria in ('UNIDADE','GRUPO','CONVENIO','ESPECIALIDADE','MEDICO','AGENDA')),
  valor text not null,
  incluir boolean not null default false,
  detalhe text,              -- UNIDADE: nome que aparece; CONVENIO: grupo
  visto date,
  primary key (categoria, valor)
);
alter table public.leads_parametro enable row level security;
create policy leads_par_unidades_publico on public.leads_parametro for select to anon
  using (categoria = 'UNIDADE' and incluir);
create policy leads_par_admin on public.leads_parametro for all to authenticated
  using (public.leads_eh_admin()) with check (public.leads_eh_admin());

-- ---------- status de venda ----------
create table if not exists public.leads_status_venda(
  ordem int primary key,
  nome text not null unique,
  bloco text not null check (bloco in ('CONVERSÃO','EM ABERTO','PERDA REAL','FALHA INTERNA','SEM CRITÉRIO'))
);
alter table public.leads_status_venda enable row level security;
create policy leads_sv_ler on public.leads_status_venda for select to anon, authenticated using (true);
create policy leads_sv_admin on public.leads_status_venda for all to authenticated
  using (public.leads_eh_admin()) with check (public.leads_eh_admin());

-- ---------- envios de listagem ----------
create table if not exists public.leads_upload(
  id bigint generated always as identity primary key,
  nome_arquivo text not null,
  linhas_lidas int not null default 0,
  linhas_novas int not null default 0,
  agenda_atualizada int not null default 0,
  enviado_em timestamptz not null default now(),
  enviado_por text default (auth.jwt() ->> 'email')
);
alter table public.leads_upload enable row level security;
create policy leads_upload_admin on public.leads_upload for all to authenticated
  using (public.leads_eh_admin()) with check (public.leads_eh_admin());

-- ---------- pacientes (leads) ----------
create table if not exists public.leads_paciente(
  id bigint generated always as identity primary key,
  cod_age text not null unique,
  unidade_cod text not null,
  data date not null,
  hora text,
  paciente text,
  celular text,
  grupo text,
  convenio text,
  plano text,
  medico text,
  especialidade text,
  status_agenda text,
  quem_abordou text,
  status_venda text references public.leads_status_venda(nome) on update cascade,
  realizacao_futura text check (realizacao_futura is null or realizacao_futura ~ '^\d{2}/\d{4}$'),
  observacao text,
  concluido_em timestamptz,
  upload_id bigint references public.leads_upload(id),
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index if not exists leads_paciente_data on public.leads_paciente(data, unidade_cod);
alter table public.leads_paciente enable row level security;

-- a linha conta pelos parâmetros atuais? (valor nunca visto: convênio/médico/agenda contam, o resto não)
create or replace function public.leads_passa(u text, g text, c text, e text, m text, a text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select incluir from leads_parametro where categoria='UNIDADE' and valor=u), false)
    and coalesce(g,'') <> '' and coalesce((select incluir from leads_parametro where categoria='GRUPO' and valor=g), false)
    and (coalesce(c,'') = '' or coalesce((select incluir from leads_parametro where categoria='CONVENIO' and valor=c), true))
    and coalesce(e,'') <> '' and coalesce((select incluir from leads_parametro where categoria='ESPECIALIDADE' and valor=e), false)
    and (coalesce(m,'') = '' or coalesce((select incluir from leads_parametro where categoria='MEDICO' and valor=m), true))
    and (coalesce(a,'') = '' or coalesce((select incluir from leads_parametro where categoria='AGENDA' and valor=a), true));
$$;

-- recepção sem login: só hoje, só o que passa nos parâmetros; altera só os 4 campos da recepção
create policy leads_pac_ler_publico on public.leads_paciente for select to anon
  using (data = public.leads_hoje() and public.leads_passa(unidade_cod, grupo, convenio, especialidade, medico, status_agenda));
create policy leads_pac_alterar_publico on public.leads_paciente for update to anon
  using (data = public.leads_hoje() and public.leads_passa(unidade_cod, grupo, convenio, especialidade, medico, status_agenda))
  with check (data = public.leads_hoje());
create policy leads_pac_admin on public.leads_paciente for all to authenticated
  using (public.leads_eh_admin()) with check (public.leads_eh_admin());

revoke all on public.leads_paciente from anon;
grant select (id, cod_age, unidade_cod, data, hora, paciente, grupo, convenio, medico, especialidade,
  quem_abordou, status_venda, realizacao_futura, observacao, concluido_em, atualizado_em) on public.leads_paciente to anon;
grant update (quem_abordou, status_venda, realizacao_futura, observacao) on public.leads_paciente to anon;

-- "Concluído em" é carimbado pelo banco: quando Quem abordou + Status ficam preenchidos (some se apagar um deles)
create or replace function public.leads_pac_touch() returns trigger
language plpgsql set search_path = public as $$
begin
  new.quem_abordou := nullif(left(btrim(coalesce(new.quem_abordou,'')), 60), '');
  new.observacao := nullif(left(btrim(coalesce(new.observacao,'')), 500), '');
  new.realizacao_futura := nullif(btrim(coalesce(new.realizacao_futura,'')), '');
  new.status_venda := nullif(new.status_venda, '');
  if new.quem_abordou is not null and new.status_venda is not null then
    if tg_op = 'INSERT' or old.concluido_em is null then new.concluido_em := coalesce(new.concluido_em, now()); else new.concluido_em := old.concluido_em; end if;
  else
    new.concluido_em := null;
  end if;
  new.atualizado_em := now();
  return new;
end $$;
drop trigger if exists leads_pac_touch on public.leads_paciente;
create trigger leads_pac_touch before insert or update on public.leads_paciente
  for each row execute function public.leads_pac_touch();

-- visão do admin (com bloco e se conta pelos parâmetros)
create or replace view public.leads_vw with (security_invoker = true) as
  select p.*, s.bloco,
    public.leads_passa(p.unidade_cod, p.grupo, p.convenio, p.especialidade, p.medico, p.status_agenda) as conta
  from public.leads_paciente p left join public.leads_status_venda s on s.nome = p.status_venda;
revoke all on public.leads_vw from anon;
grant select on public.leads_vw to authenticated;

-- ---------- importar listagem (só admin) ----------
-- linhas: [{cod,unid,data,hora,pac,cel,grupo,conv,plano,med,esp,agenda}] (já em MAIÚSCULAS e sem espaços sobrando)
-- valores: [{cat,v,inc,det}] valores vistos no arquivo (novos entram com a decisão do admin; os já cadastrados só ganham "visto")
create or replace function public.leads_importar(arquivo text, linhas jsonb, valores jsonb, upload_id bigint default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  up bigint := upload_id;
  n_novos int; n_agenda int;
begin
  if not public.leads_eh_admin() then raise exception 'Só o administrador pode enviar listagens.'; end if;

  insert into leads_parametro(categoria, valor, incluir, detalhe, visto)
  select x->>'cat', x->>'v', coalesce((x->>'inc')::boolean, false), nullif(x->>'det',''), leads_hoje()
  from jsonb_array_elements(coalesce(valores,'[]')) x
  where coalesce(x->>'v','') <> ''
  on conflict (categoria, valor) do update set visto = excluded.visto,
    detalhe = coalesce(leads_parametro.detalhe, excluded.detalhe);

  if up is null then
    insert into leads_upload(nome_arquivo, linhas_lidas) values (coalesce(arquivo,'listagem'), 0) returning id into up;
  end if;

  with l as (
    select x->>'cod' cod, x->>'unid' unid, (x->>'data')::date data, x->>'hora' hora, x->>'pac' pac, x->>'cel' cel,
      x->>'grupo' grupo, x->>'conv' conv, x->>'plano' plano, x->>'med' med, x->>'esp' esp, nullif(x->>'agenda','') agenda
    from jsonb_array_elements(coalesce(linhas,'[]')) x where coalesce(x->>'cod','') <> ''
  ), ag as (
    update leads_paciente p set status_agenda = l.agenda
    from l where p.cod_age = l.cod and l.agenda is not null and p.status_agenda is distinct from l.agenda
    returning p.id
  ), ins as (
    insert into leads_paciente(cod_age, unidade_cod, data, hora, paciente, celular, grupo, convenio, plano, medico, especialidade, status_agenda, upload_id)
    select distinct on (cod) cod, unid, data, hora, pac, cel, grupo, conv, plano, med, esp, agenda, up
    from l where data is not null and leads_passa(unid, grupo, conv, esp, med, agenda)
    on conflict (cod_age) do nothing
    returning id
  )
  select (select count(*) from ins), (select count(*) from ag) into n_novos, n_agenda;

  update leads_upload set linhas_novas = linhas_novas + n_novos, agenda_atualizada = agenda_atualizada + n_agenda,
    linhas_lidas = linhas_lidas + jsonb_array_length(coalesce(linhas,'[]'))
  where id = up;
  return jsonb_build_object('upload_id', up, 'novos', n_novos, 'agenda', n_agenda);
end $$;
revoke all on function public.leads_importar(text, jsonb, jsonb, bigint) from public, anon;
grant execute on function public.leads_importar(text, jsonb, jsonb, bigint) to authenticated;
grant execute on function public.leads_passa(text,text,text,text,text,text) to anon, authenticated;
grant execute on function public.leads_hoje() to anon, authenticated;
grant execute on function public.leads_eh_admin() to anon, authenticated;

-- contagem de leads dos últimos 90 dias por valor de parâmetro (tela Parâmetros do admin)
create or replace function public.leads_contagem() returns table(categoria text, valor text, qtd bigint)
language sql stable security invoker set search_path = public as $$
  select x.c, x.v, count(*) from leads_paciente p,
    lateral (values ('UNIDADE', p.unidade_cod), ('GRUPO', p.grupo), ('CONVENIO', p.convenio),
                    ('ESPECIALIDADE', p.especialidade), ('MEDICO', p.medico), ('AGENDA', p.status_agenda)) x(c, v)
  where p.data >= leads_hoje() - 90 and coalesce(x.v, '') <> ''
  group by 1, 2;
$$;
revoke all on function public.leads_contagem() from public, anon;
grant execute on function public.leads_contagem() to authenticated;
insert into public.leads_parametro(categoria,valor,incluir,detalhe) values
('UNIDADE','AB',true,'ASSIS BRASIL'),
('UNIDADE','ALVO',true,'ALVORADA'),
('UNIDADE','CACH',true,'CACHOEIRINHA'),
('UNIDADE','CNAS',true,'CANOAS'),
('UNIDADE','CAVA',true,'CAVALHADA'),
('UNIDADE','CENT',true,'CENTRO'),
('UNIDADE','GRAV',true,'GRAVATAÍ'),
('UNIDADE','REST',true,'RESTINGA'),
('UNIDADE','VIAM',true,'VIAMÃO'),
('UNIDADE','TELE',false,'TELEMEDICINA'),
('GRUPO','ASSINANTE SALUTE',true,null),
('GRUPO','PARTICULAR',true,null),
('GRUPO','PRÓPRIOS',false,null),
('GRUPO','RODOVIÁRIOS',false,null),
('GRUPO','CREDENCIADOS',false,null),
('CONVENIO','ASSINANTE PROMOCIONAL',true,'ASSINANTE SALUTE'),
('CONVENIO','ASSINANTE SALUTE',true,'ASSINANTE SALUTE'),
('CONVENIO','ASSINANTE SALUTE #PROVISÓRIO#',true,'ASSINANTE SALUTE'),
('CONVENIO','CABERGS',true,'CREDENCIADOS'),
('CONVENIO','CAF - RBS',true,'CREDENCIADOS'),
('CONVENIO','CCG - HAPVIDA - ALVORADA',true,'CREDENCIADOS'),
('CONVENIO','CCG - HAPVIDA - ASSIS BRASIL',true,'CREDENCIADOS'),
('CONVENIO','CCG - HAPVIDA - CACHOEIRINHA',true,'CREDENCIADOS'),
('CONVENIO','CCG - HAPVIDA - CANOAS',true,'CREDENCIADOS'),
('CONVENIO','CCG - HAPVIDA - CAVALHADA',true,'CREDENCIADOS'),
('CONVENIO','CCG - HAPVIDA - CENTRO',true,'CREDENCIADOS'),
('CONVENIO','CCG - HAPVIDA - GRAVATAÍ',true,'CREDENCIADOS'),
('CONVENIO','CCG - HAPVIDA - RESTINGA',true,'CREDENCIADOS'),
('CONVENIO','CCG - HAPVIDA - VIAMÃO',true,'CREDENCIADOS'),
('CONVENIO','CORTESIA',true,'PRÓPRIOS'),
('CONVENIO','CORTESIA RODOVIÁRIOS',true,'RODOVIÁRIOS'),
('CONVENIO','DANAMED',true,'CREDENCIADOS'),
('CONVENIO','DOCTOR CLIN',true,'CREDENCIADOS'),
('CONVENIO','EXCLUSIVO OFTALMOLOGIA',true,'CREDENCIADOS'),
('CONVENIO','GKN SAUDE',true,'CREDENCIADOS'),
('CONVENIO','LZ',true,'CREDENCIADOS'),
('CONVENIO','ODONTOLOGIA - CONTRATADOS',true,'PRÓPRIOS'),
('CONVENIO','PARTICULAR',true,'PARTICULAR'),
('CONVENIO','RENASCER',true,'CREDENCIADOS'),
('CONVENIO','RODOVIÁRIOS - PAGAMENTO NO ATO',true,'RODOVIÁRIOS'),
('CONVENIO','RODOVIÁRIOS NORTE',true,'RODOVIÁRIOS'),
('CONVENIO','RODOVIÁRIOS SUL',true,'RODOVIÁRIOS'),
('CONVENIO','SALUTE FUNCIONÁRIOS',true,'PRÓPRIOS'),
('CONVENIO','SAÚDE MOINHOS',true,'CREDENCIADOS'),
('ESPECIALIDADE','ALERGOLOGIA',true,null),
('ESPECIALIDADE','CARDIOLOGIA',true,null),
('ESPECIALIDADE','CARDIOLOGIA INFANTIL',true,null),
('ESPECIALIDADE','CIRURGIA GERAL',true,null),
('ESPECIALIDADE','CIRURGIA VASCULAR',true,null),
('ESPECIALIDADE','CLÍNICO GERAL',true,null),
('ESPECIALIDADE','DERMATOLOGIA',true,null),
('ESPECIALIDADE','ENDOCRINOLOGIA',true,null),
('ESPECIALIDADE','ENDOCRINOLOGIA INFANTIL',true,null),
('ESPECIALIDADE','GASTRO (CIRURGIAO DO APARELHO DIGESTIVO)',true,null),
('ESPECIALIDADE','GASTRO. INFANTIL',true,null),
('ESPECIALIDADE','GASTROENTEROLOGIA',true,null),
('ESPECIALIDADE','GERIATRIA',true,null),
('ESPECIALIDADE','GINECOLOGIA',true,null),
('ESPECIALIDADE','HEMATOLOGIA',true,null),
('ESPECIALIDADE','NEFROLOGIA',true,null),
('ESPECIALIDADE','NEUROLOGIA',true,null),
('ESPECIALIDADE','NEUROLOGIA INFANTIL',true,null),
('ESPECIALIDADE','NUTRICAO',true,null),
('ESPECIALIDADE','OFTALMOLOGIA',true,null),
('ESPECIALIDADE','OTORRINOLARINGOLOGIA',true,null),
('ESPECIALIDADE','PEDIATRIA',true,null),
('ESPECIALIDADE','PNEUMOLOGIA',true,null),
('ESPECIALIDADE','PNEUMOLOGIA INFANTIL',true,null),
('ESPECIALIDADE','PROCEDIMENTO AMBULATORIAL',true,null),
('ESPECIALIDADE','PROCTOLOGIA',true,null),
('ESPECIALIDADE','PSIQUIATRIA',true,null),
('ESPECIALIDADE','REUMATOLOGIA',true,null),
('ESPECIALIDADE','TRAUMATOLOGIA',true,null),
('ESPECIALIDADE','UROLOGIA',true,null),
('ESPECIALIDADE','ACUPUNTURA',false,null),
('ESPECIALIDADE','ECOCARDIOGRAMA',false,null),
('ESPECIALIDADE','ECOGRAFIA',false,null),
('ESPECIALIDADE','ENFERMAGEM',false,null),
('ESPECIALIDADE','ERGOMETRIA',false,null),
('ESPECIALIDADE','ESPIROMETRIA',false,null),
('ESPECIALIDADE','FISIOTERAPIA - AVALIAÇÃO',false,null),
('ESPECIALIDADE','FISIOTERAPIA - SESSÃO',false,null),
('ESPECIALIDADE','FONOAUDIOLOGIA',false,null),
('ESPECIALIDADE','ODONTO CIRURGIA',false,null),
('ESPECIALIDADE','ODONTO IMPLANTODONTIA',false,null),
('ESPECIALIDADE','ODONTO ORTODONTIA',false,null),
('ESPECIALIDADE','ODONTO PEDIATRIA',false,null),
('ESPECIALIDADE','ODONTO PERIODONTIA',false,null),
('ESPECIALIDADE','ODONTO PRÓTESE',false,null),
('ESPECIALIDADE','ODONTO TRATAMENTO CANAL',false,null),
('ESPECIALIDADE','ODONTOLOGIA AVALIAÇÃO',false,null),
('ESPECIALIDADE','ODONTOLOGIA CLINICA',false,null),
('ESPECIALIDADE','OFTALMOLOGIA - CCG',false,null),
('ESPECIALIDADE','OFTALMOLOGIA - CONVENIOS EXTERNOS',false,null),
('ESPECIALIDADE','PSICOLOGIA',false,null),
('AGENDA','AGE. CONFIRMADO',true,null),
('AGENDA','AGENDADO',true,null),
('AGENDA','GEROU ATD',true,null),
('AGENDA','CANCELADO',false,null),
('AGENDA','BLOQUEADO',false,null)
on conflict do nothing;
insert into public.leads_status_venda(ordem,nome,bloco) values
(1,'1 - FALTA','SEM CRITÉRIO'),
(2,'2 - SEM PEDIDO DE EXAMES','SEM CRITÉRIO'),
(3,'3 - VENDA REALIZADA TOTAL','CONVERSÃO'),
(4,'4 - VENDA PARCIAL','CONVERSÃO'),
(5,'5 - IRÁ REALIZAR PELO SUS','PERDA REAL'),
(6,'6 - IRÁ REALIZAR EM OUTRO LOCAL POR CONVENIÊNCIA/LOCALIZAÇÃO','PERDA REAL'),
(7,'7 - LINK ENVIADO','EM ABERTO'),
(8,'8 - LIMITAÇÃO FINANCEIRA','PERDA REAL'),
(9,'9 - EXAME NÃO PODE SER VENDIDO ANTECIP.','SEM CRITÉRIO'),
(10,'10 - EXAME COM DATA FUTURA','EM ABERTO'),
(11,'11 - PREFERE PAGAR NO DIA DO EXAME','PERDA REAL'),
(12,'12 - IRÁ REALIZAR ORÇAMENTO EXTERNO','EM ABERTO'),
(13,'13 - ORÇAMENTO APRESENTADO E NÃO COMPROU','PERDA REAL'),
(14,'14 - NÃO ABORDADO PELA RECEPÇÃO','FALHA INTERNA'),
(15,'15 - CANCELAMENTO DE AGENDA','SEM CRITÉRIO'),
(16,'16 - VAI REALIZAR PELO CONVÊNIO','SEM CRITÉRIO')
on conflict do nothing;
