-- ============================================================
-- MIGRAÇÃO 46 — Quem pode gerar diplomas (21/12/2026)
--
-- PROBLEMA: a migration_45 usava pode_editar_turma() para liberar o diploma.
-- Essa regra EXIGE turma não finalizada; numa turma finalizada (ex.: 23º CFO)
-- o admin da turma deixava de ver "Gerar Diploma" e a geração era recusada.
-- Gerar diploma não altera nota nenhuma, então a regra passa a ser:
--   * desenvolvedor, admin_institucional: sempre;
--   * admin: SOMENTE da própria turma (mesmo finalizada).
-- Aluno e visitante nunca. Sempre isolado por turma_id.
-- ============================================================

create or replace function public.pode_gerar_diploma_turma(p_turma_id uuid, p_usuario_id uuid default auth.uid())
returns boolean
language plpgsql security definer set search_path = public stable
as $$
declare
  v_role public.app_role;
  v_minha_turma uuid;
begin
  if p_turma_id is null then return false; end if;
  select role, turma_id into v_role, v_minha_turma from public.profiles where id = p_usuario_id;
  if v_role is null then return false; end if;
  if v_role in ('desenvolvedor', 'admin_institucional') then return true; end if;
  if v_role = 'admin' then return v_minha_turma = p_turma_id; end if;
  return false;
end;
$$;
grant execute on function public.pode_gerar_diploma_turma(uuid, uuid) to authenticated;

drop policy if exists "registros_diploma_select_admin" on public.registros_diploma;
create policy "registros_diploma_select_admin" on public.registros_diploma
  for select using (public.pode_gerar_diploma_turma(turma_id));

-- Ano e nº do processo por turma: função própria (o UPDATE direto em turmas
-- exige pode_configurar_turma, que também bloqueia turma finalizada).
create or replace function public.salvar_config_diploma(p_turma_id uuid, p_ano integer, p_processo text)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if not public.pode_gerar_diploma_turma(p_turma_id) then
    raise exception 'Sem permissão para configurar o registro de diploma desta turma.';
  end if;
  if p_ano is null or p_ano < 2000 or p_ano > 2100 or coalesce(trim(p_processo), '') = '' then
    raise exception 'Ano e processo inválidos.';
  end if;
  -- colunas protegidas por trigger de ciclo de vida não incluem estas duas
  update public.turmas
     set ano_registro_diploma = p_ano,
         processo_registro_diploma = trim(p_processo)
   where id = p_turma_id;
end;
$$;
grant execute on function public.salvar_config_diploma(uuid, integer, text) to authenticated;

-- Mesma função da migration_45, trocando só a verificação de permissão.
create or replace function public.registros_diploma_turma(p_turma_id uuid, p_forcar boolean default false)
returns table (
  r_aluno_id uuid,
  r_nome text,
  r_matricula text,
  r_folha integer,
  r_ano integer,
  r_processo text
)
language plpgsql security definer set search_path = public
as $$
declare
  v_ano integer;
  v_processo text;
  v_falta boolean;
begin
  if p_turma_id is null then
    raise exception 'p_turma_id é obrigatório.';
  end if;
  if not public.pode_gerar_diploma_turma(p_turma_id) then
    raise exception 'Sem permissão para gerar registros de diploma desta turma.';
  end if;

  select coalesce(t.ano_registro_diploma, extract(year from now())::integer),
         coalesce(nullif(trim(t.processo_registro_diploma), ''), '001')
    into v_ano, v_processo
  from public.turmas t where t.id = p_turma_id;

  -- concluintes da turma
  create temporary table if not exists _conc (aluno_id uuid, nome text, matricula text, ordem integer) on commit drop;
  truncate _conc;
  insert into _conc (aluno_id, nome, matricula, ordem)
  select p.id, p.nome_completo, p.matricula_academia,
         (row_number() over (
            order by translate(lower(p.nome_completo),
                               'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'),
                     p.nome_completo
          ))::integer
  from public.profiles p
  where p.turma_id = p_turma_id
    and p.role = 'aluno'
    and p.matriculado_cfo1 and p.matriculado_cfo2 and p.matriculado_cfo3
    and not exists (select 1 from public.desligamentos d where d.aluno_id = p.id);

  select exists (
    select 1 from _conc c
    left join public.registros_diploma rd on rd.aluno_id = c.aluno_id
    where rd.aluno_id is null
  ) into v_falta;

  if p_forcar or v_falta then
    delete from public.registros_diploma rd where rd.turma_id = p_turma_id;
    insert into public.registros_diploma (aluno_id, turma_id, folha)
    select c.aluno_id, p_turma_id, c.ordem from _conc c;
  end if;

  return query
  select c.aluno_id, c.nome, c.matricula, rd.folha, v_ano, v_processo
  from _conc c
  join public.registros_diploma rd on rd.aluno_id = c.aluno_id
  order by rd.folha;
end;
$$;

grant execute on function public.registros_diploma_turma(uuid, boolean) to authenticated;

select 'ok' as resultado;
