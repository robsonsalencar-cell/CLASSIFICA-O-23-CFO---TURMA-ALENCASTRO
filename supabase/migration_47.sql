-- ============================================================
-- MIGRAÇÃO 47 — Tipo de curso da turma (CFO x CAOS) — 21/12/2026
--
-- O 3º CAOS (Curso de Adaptação de Oficiais de Saúde) é uma turma separada,
-- com matérias próprias e um módulo só. Não entra em nenhum ranking do CFO
-- (todas as funções de ranking já são escopadas por turma_id).
--
--   tipo_curso = 'cfo'  -> comportamento de sempre (CFO I, II, III, Geral)
--   tipo_curso = 'caos' -> uma única aba de notas; matéria livre (a lista
--                          de matérias é o que for sendo lançado)
-- ============================================================

alter table public.turmas
  add column if not exists tipo_curso text not null default 'cfo';

alter table public.turmas drop constraint if exists turmas_tipo_curso_check;
alter table public.turmas
  add constraint turmas_tipo_curso_check check (tipo_curso in ('cfo', 'caos'));

-- Cria a turma do 3º CAOS (sem brasão por enquanto), se ainda não existir.
insert into public.turmas (nome_turma, subtitulo_turma, tipo_curso, titulo_pagina_modulo, titulo_pagina_geral, subtitulo_pagina)
select '3º CAOS - Saúde',
       'Curso de Adaptação de Oficiais de Saúde',
       'caos',
       'Classificação – 3º CAOS',
       'CLASSIFICAÇÃO – 3º CAOS',
       'Painel de desempenho dos alunos – 3º CAOS Saúde'
where not exists (select 1 from public.turmas where tipo_curso = 'caos');

select id, nome_turma, tipo_curso from public.turmas order by created_at;
