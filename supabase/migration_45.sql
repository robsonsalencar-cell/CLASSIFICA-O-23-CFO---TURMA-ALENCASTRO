-- ============================================================
-- MIGRAÇÃO 45 — Registro do diploma (Academia + apostilamento DEIP/PMMT)
--
-- Conforme "ORIENTAÇÕES PARA PREENCHIMENTO DOS REGISTROS DOS DIPLOMAS":
--   número  = matrícula da Academia do aluno (matricula_academia), sem alteração
--   livro   = 01 (e 01-B no apostilamento)
--   folha   = sequência pela ORDEM ALFABÉTICA dos concluintes (1, 2, 3...)
--   processo= 001/<ano de conclusão> (e 001-B/<ano>)
--
-- * Concluinte = aluno da turma, matriculado nos 3 módulos e sem desligamento.
-- * Ordem alfabética ignora acentos e maiúsculas.
-- * A folha fica GRAVADA (tabela registros_diploma) — não muda sozinha quando
--   entra/sai aluno; só é recalculada se ainda faltar folha para algum
--   concluinte ou quando o admin pedir (p_forcar = true).
-- * Ano e número do processo são POR TURMA (colunas novas em turmas).
-- * Sempre isolado por turma_id; só admin da turma consegue ler/gerar.
-- ============================================================

alter table public.turmas
  add column if not exists ano_registro_diploma integer,
  add column if not exists processo_registro_diploma text not null default '001';

create table if not exists public.registros_diploma (
  aluno_id uuid primary key references public.profiles(id) on delete cascade,
  turma_id uuid not null references public.turmas(id) on delete cascade,
  folha integer not null,
  criado_em timestamptz not null default now(),
  unique (turma_id, folha)
);

alter table public.registros_diploma enable row level security;
-- Sem policies de escrita: gravação só via função SECURITY DEFINER abaixo.
drop policy if exists "registros_diploma_select_admin" on public.registros_diploma;
create policy "registros_diploma_select_admin" on public.registros_diploma
  for select using (public.pode_editar_turma(turma_id));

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
  if not public.pode_editar_turma(p_turma_id) then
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
