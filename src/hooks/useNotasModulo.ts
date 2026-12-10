import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useAuth, useEffectiveAlunoId } from "@/contexts/AuthContext";
import { useTurma } from "@/contexts/TurmaContext";

export type TabelaModulo = "notas_cfo1" | "notas_cfo2" | "notas_cfo3";

export interface NotaRow {
  id: string;
  aluno_id: string;
  materia: string;
  vc: number | null;
  vc_lista: number[] | null;
  vf: number | null;
  nota_final: number | null;
  verif_2a_epoca: number | null;
  media_2a_epoca: number | null;
  updated_at: string;
  // preenchido via join manual com profiles, para exibição no admin
  aluno_nome?: string;
  aluno_matricula?: string | null;
}

/**
 * Lê as notas de um módulo.
 * - Aluno comum: RLS já garante que só vê as próprias linhas — a menos que
 *   a turma esteja com "ranking_publico" ligado, aí vê a turma inteira.
 * - Admin em "Visão Geral": vê todos os alunos DA TURMA EM FOCO.
 * - Admin "simulando" um aluno: vê só as linhas daquele aluno — a menos que
 *   a turma esteja com "ranking_publico" ligado, aí vê a turma inteira (pra
 *   a pré-visualização bater com o que o aluno realmente veria).
 */
export function useNotasModulo(tabela: TabelaModulo) {
  const { isAdmin } = useAuth();
  const effectiveAlunoId = useEffectiveAlunoId();
  const { turmaAtualId, turmaAtual, loading: turmaCarregando } = useTurma();
  const [rows, setRows] = useState<NotaRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const rankingPublicoLiberado = Boolean(turmaAtual?.ranking_publico);

  // Numera cada busca: se a turma (ou o aluno simulado) mudar enquanto uma busca
  // anterior ainda está em andamento, a resposta atrasada é descartada em vez de
  // sobrescrever a tela com dados de outra turma.
  const buscaAtual = useRef(0);

  const fetchData = useCallback(async () => {
    const minhaBusca = ++buscaAtual.current;
    const obsoleta = () => minhaBusca !== buscaAtual.current;
    setLoading(true);
    setError(null);

    // Vê a turma inteira (nomes + notas de todos) quando: é admin em visão
    // geral (sem simular ninguém), OU a turma está com ranking público
    // liberado — nesse segundo caso vale tanto pro aluno real quanto pro
    // admin simulando, pra pré-visualização bater com o que o aluno vê.
    const verTurmaInteira = (isAdmin && !effectiveAlunoId) || rankingPublicoLiberado;

    // Admin sempre teve (e continua tendo) acesso à linha inteira de
    // `profiles` via RLS — pode usar o embed do PostgREST direto. Um aluno
    // comum (ranking público ligado) NÃO tem mais esse acesso de propósito
    // (ver migration_38: fechamos o vazamento de CPF/RG/endereço/etc de
    // colega via essa exceção) — nome/matrícula do colega, nesse caso,
    // vêm de uma função dedicada que só devolve esses 2 campos.
    const usarEmbedDeProfiles = isAdmin;

    // SEGURANÇA/ISOLAMENTO ENTRE TURMAS: enquanto a turma em foco ainda não foi
    // definida (carregamento inicial), NÃO se busca nada. Antes essa busca saía
    // sem filtro nenhum e trazia os alunos de TODAS as turmas — se ela chegasse
    // depois da busca certa, o ranking de uma turma misturava os alunos da outra.
    if (verTurmaInteira && !turmaAtualId) {
      setRows([]);
      // Ainda carregando as turmas → continua "carregando" (a busca certa vem logo
      // depois). Se já carregou e não há turma nenhuma, não há o que mostrar.
      setLoading(turmaCarregando);
      return;
    }

    let query = supabase
      .from(tabela)
      .select(
        verTurmaInteira && usarEmbedDeProfiles
          ? "id, aluno_id, materia, vc, vc_lista, vf, nota_final, verif_2a_epoca, media_2a_epoca, updated_at, profiles(nome_completo, matricula)"
          : "id, aluno_id, materia, vc, vc_lista, vf, nota_final, verif_2a_epoca, media_2a_epoca, updated_at"
      );

    if (!verTurmaInteira && effectiveAlunoId) {
      query = query.eq("aluno_id", effectiveAlunoId);
    } else if (verTurmaInteira && turmaAtualId) {
      // Busca primeiro os IDs dos alunos da turma (query simples e confiável),
      // depois filtra as notas por esses IDs — evita depender de filtro por
      // coluna de tabela relacionada, que tem comportamento inconsistente
      // dependendo da versão/configuração do PostgREST.
      const colunaMatricula = `matriculado_${tabela.replace("notas_", "")}`;
      let ids: string[] = [];

      if (!usarEmbedDeProfiles) {
        // ALUNO com ranking público: a tabela `profiles` só devolve a linha
        // dele mesmo (migration_38), então a lista da turma vem de uma função
        // dedicada (migration_44) que devolve só id/nome/matrícula/flags.
        const { data: lista, error: erroLista } = await supabase.rpc("alunos_turma_ranking_publico", {
          p_turma_id: turmaAtualId,
        });
        if (obsoleta()) return;
        if (erroLista) {
          setError(erroLista.message);
          setRows([]);
          setLoading(false);
          return;
        }
        ids = (lista ?? []).filter((a: any) => a[colunaMatricula] === true).map((a: any) => a.id);
      } else {
        // Busca primeiro os IDs dos alunos da turma (query simples e
        // confiável), depois filtra as notas por esses IDs — evita depender
        // de filtro por coluna de tabela relacionada, que tem comportamento
        // inconsistente dependendo da versão/configuração do PostgREST.
        const { data: alunosDaTurma, error: erroAlunos } = await supabase
          .from("profiles")
          .select("id")
          .eq("turma_id", turmaAtualId)
          .eq(colunaMatricula, true);

        if (obsoleta()) return;
        if (erroAlunos) {
          setError(erroAlunos.message);
          setRows([]);
          setLoading(false);
          return;
        }
        ids = (alunosDaTurma ?? []).map((a) => a.id);
      }

      if (ids.length === 0) {
        setRows([]);
        setLoading(false);
        return;
      }
      query = query.in("aluno_id", ids);
    }

    // O Supabase/PostgREST devolve no MÁXIMO 1000 linhas por consulta (sem avisar).
    // Uma turma de 67 alunos com 15+ matérias já passa disso e as últimas matérias
    // (em ordem alfabética, ex.: "Tiro Policial") sumiam. Por isso busca em páginas.
    const TAM_PAGINA = 1000;
    const todas: any[] = [];
    let error: { message: string } | null = null;
    for (let inicio = 0; ; inicio += TAM_PAGINA) {
      const { data: pagina, error: erroPagina } = await query
        .order("materia", { ascending: true })
        .order("id", { ascending: true })
        .range(inicio, inicio + TAM_PAGINA - 1);
      if (obsoleta()) return;
      if (erroPagina) {
        error = erroPagina;
        break;
      }
      todas.push(...(pagina ?? []));
      if (!pagina || pagina.length < TAM_PAGINA) break;
    }
    const data = todas;

    if (error) {
      setError(error.message);
      setRows([]);
      setLoading(false);
      return;
    }

    if (verTurmaInteira && !usarEmbedDeProfiles && turmaAtualId) {
      // Aluno vendo a turma inteira via ranking público: busca nome/matrícula
      // de todo mundo pela função dedicada (só esses 2 campos, nunca a ficha
      // completa — ver migration_38).
      const { data: nomes, error: erroNomes } = await supabase.rpc("alunos_turma_ranking_publico", {
        p_turma_id: turmaAtualId,
      });
      if (obsoleta()) return;
      if (erroNomes) {
        setError(erroNomes.message);
        setRows([]);
        setLoading(false);
        return;
      }
      const nomesPorId = new Map<string, { nome_completo: string; matricula: string | null }>(
        (nomes ?? []).map((n: any) => [n.id, n])
      );
      const mapped = (data ?? []).map((r: any) => ({
        ...r,
        aluno_nome: nomesPorId.get(r.aluno_id)?.nome_completo,
        aluno_matricula: nomesPorId.get(r.aluno_id)?.matricula ?? null,
      }));
      setRows(mapped);
    } else {
      const mapped = (data ?? []).map((r: any) => ({
        ...r,
        aluno_nome: r.profiles?.nome_completo,
        aluno_matricula: r.profiles?.matricula ?? null,
      }));
      setRows(mapped);
    }
    setLoading(false);
  }, [tabela, isAdmin, effectiveAlunoId, turmaAtualId, rankingPublicoLiberado, turmaCarregando]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  /** Admin: cria ou atualiza a nota de um aluno em uma matéria (upsert) */
  async function salvarNota(params: {
    aluno_id: string;
    materia: string;
    vc_lista?: number[] | null;
    vf?: number | null;
    nota_final?: number | null;
    verif_2a_epoca?: number | null;
    media_2a_epoca?: number | null;
  }) {
    const { error } = await supabase
      .from(tabela)
      .upsert(
        { ...params, updated_at: new Date().toISOString() },
        { onConflict: "aluno_id,materia" }
      );
    if (!error) await fetchData();
    return { error: error?.message ?? null };
  }

  async function excluirNota(id: string) {
    const { error } = await supabase.from(tabela).delete().eq("id", id);
    if (!error) await fetchData();
    return { error: error?.message ?? null };
  }

  return { rows, loading, error, refetch: fetchData, salvarNota, excluirNota };
}
