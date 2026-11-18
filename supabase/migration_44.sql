-- ============================================================
-- MIGRAÇÃO 44 — Ranking público: aluno passa a ver a turma INTEIRA
--
-- Sintoma (18/11/2026): com "Ranking p/ alunos" LIGADO na 24ª CFO, a aluna
-- Klariane via só ela mesma no ranking ("Total de alunos: 1", "1º lugar"),
-- com posição e médias erradas.
--
-- Causa: desde a migration_38 o aluno só consegue ler a PRÓPRIA linha de
-- `profiles` (fechamento do vazamento de CPF/RG/etc.). A tela, porém, ainda
-- montava a lista de colegas lendo `profiles` — voltava só a linha dela e as
-- notas eram filtradas por esse único id.
--
-- Esta função devolve, para quem tem permissão (admin da turma, visitante ou
-- aluno da própria turma com ranking_publico = true), SÓ o necessário para o
-- ranking: id, nome, matrícula (da escola) e os 3 flags de matrícula por
-- módulo — nunca CPF/RG/endereço/etc. Mesmas condições de liberação da
-- função nomes_turma_ranking_publico. Todas as colunas com alias de tabela
-- (evita o erro "column reference is ambiguous" da migration_38).
-- ============================================================

create or replace function public.alunos_turma_ranking_publico(p_turma_id uuid)
returns table (
  id uuid,
  nome_completo text,
  matricula text,
  matriculado_cfo1 boolean,
  matriculado_cfo2 boolean,
  matriculado_cfo3 boolean
)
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
    raise exception 'Sem permissão para ver os alunos desta turma.';
  end if;

  return query
  select p.id, p.nome_completo, p.matricula,
         p.matriculado_cfo1, p.matriculado_cfo2, p.matriculado_cfo3
  from public.profiles p
  where p.turma_id = p_turma_id;
end;
$$;

grant execute on function public.alunos_turma_ranking_publico(uuid) to authenticated;

select 'ok' as resultado;
