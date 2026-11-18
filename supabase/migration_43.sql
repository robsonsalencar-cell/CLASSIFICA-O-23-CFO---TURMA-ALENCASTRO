-- ============================================================
-- MIGRAÇÃO 43 — Corrige "column reference "id" is ambiguous"
--
-- Sintoma (18/11/2026): aluno da 24ª CFO (Klariane Ramos de Souza) entrava
-- e TODAS as telas ficavam zeradas (0 alunos, NaN, Infinity, ranking vazio),
-- com a mensagem de erro "column reference "id" is ambiguous".
--
-- Causa: a função nomes_turma_ranking_publico (migration_38) declara a saída
-- como `returns table (id uuid, ...)`. Dentro dela, o trecho
--   exists (select 1 from public.profiles where id = auth.uid() ...)
-- usa `id` sem prefixo — e o Postgres não sabe se é a coluna de saída ou a
-- coluna da tabela. Para ADMIN a função nunca chega nesse trecho (a primeira
-- condição já libera), por isso só quebrava para ALUNO com "Ranking p/ alunos"
-- ligado na turma. Correção: prefixar todas as colunas com alias de tabela.
-- ============================================================

create or replace function public.nomes_turma_ranking_publico(p_turma_id uuid)
returns table (id uuid, nome_completo text, matricula text)
language plpgsql security definer set search_path = public stable
as $$
begin
  if p_turma_id is null then
    raise exception 'p_turma_id é obrigatório.';
  end if;

  if not (
    public.pode_editar_turma(p_turma_id)
    or exists (select 1 from public.profiles pv where pv.id = auth.uid() and pv.role = 'visitante')
    or exists (
      select 1 from public.profiles pr
      join public.turmas t on t.id = pr.turma_id
      where pr.id = auth.uid() and pr.turma_id = p_turma_id
        and pr.role = 'aluno' and t.ranking_publico = true
    )
  ) then
    raise exception 'Sem permissão para ver os nomes desta turma.';
  end if;

  return query
  select p.id, p.nome_completo, p.matricula
  from public.profiles p
  where p.turma_id = p_turma_id;
end;
$$;

grant execute on function public.nomes_turma_ranking_publico(uuid) to authenticated;

select 'ok' as resultado;
