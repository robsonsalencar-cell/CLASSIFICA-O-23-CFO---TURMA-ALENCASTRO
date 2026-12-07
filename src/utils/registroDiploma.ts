import { supabase } from "@/lib/supabaseClient";
import { dataPorExtenso } from "@/utils/numeroExtenso";
import { formatarRgPm } from "@/utils/formatadores";
import type { DadosExportacaoDiploma, RegistroDiploma } from "@/utils/exportDiploma";

export interface RegistroDiplomaAluno extends RegistroDiploma {
  alunoId: string;
  nome: string;
  matricula: string | null; // matrícula da Academia (pode faltar)
}

/**
 * Busca (e, se faltar, calcula e grava) os registros de diploma de TODOS os
 * concluintes de UMA turma. Sempre escopado por turma_id; só admin da turma
 * consegue (a função SQL valida). `forcar` recalcula as folhas do zero.
 */
export async function buscarRegistrosDiplomaTurma(
  turmaId: string,
  forcar = false
): Promise<{ registros: RegistroDiplomaAluno[]; erro: string | null }> {
  const { data, error } = await supabase.rpc("registros_diploma_turma", { p_turma_id: turmaId, p_forcar: forcar });
  if (error) return { registros: [], erro: error.message };
  const registros = ((data ?? []) as any[]).map((r) => ({
    alunoId: r.r_aluno_id as string,
    nome: r.r_nome as string,
    matricula: (r.r_matricula as string | null)?.trim() || null,
    numero: ((r.r_matricula as string | null) ?? "").trim(),
    folha: r.r_folha as number,
    ano: r.r_ano as number,
    processo: r.r_processo as string,
  }));
  return { registros, erro: null };
}

/** Monta os dados do diploma de um aluno (busca no banco os dados pessoais e a data de conclusão). */
export async function montarDadosDiploma(
  alunoId: string,
  config: {
    comandante_apmcv_nome: string | null;
    comandante_apmcv_posto: string | null;
    responsavel_assinatura_nome: string;
    responsavel_assinatura_posto: string;
  },
  registro: RegistroDiploma | null
): Promise<DadosExportacaoDiploma | null> {
  const { data: bio } = await supabase
    .from("profiles")
    .select("nome_completo, filiacao_pai, filiacao_mae, rg_pm, data_nascimento, naturalidade, tema_tcc, data_apresentacao_tcc, turma_id")
    .eq("id", alunoId)
    .single();
  if (!bio) return null;
  const { data: comissaoGeral } = await supabase
    .from("comissoes_encerramento")
    .select("data_reuniao")
    .eq("tipo_ata", "ata_classificacao_geral")
    .eq("turma_id", bio.turma_id)
    .order("criado_em", { ascending: false })
    .limit(1)
    .maybeSingle();
  return {
    nomeAluno: bio.nome_completo,
    filiacaoPai: bio.filiacao_pai,
    filiacaoMae: bio.filiacao_mae,
    rgPm: formatarRgPm(bio.rg_pm),
    dataNascimento: bio.data_nascimento ? new Date(bio.data_nascimento).toLocaleDateString("pt-BR", { timeZone: "UTC" }) : null,
    naturalidade: bio.naturalidade,
    temaTcc: bio.tema_tcc,
    dataApresentacaoTcc: bio.data_apresentacao_tcc ? dataPorExtenso(new Date(bio.data_apresentacao_tcc + "T00:00:00")) : null,
    dataConclusaoCurso: comissaoGeral?.data_reuniao ? dataPorExtenso(new Date(comissaoGeral.data_reuniao + "T00:00:00")) : null,
    comandanteNome: config.comandante_apmcv_nome,
    comandantePosto: config.comandante_apmcv_posto,
    responsavelNome: config.responsavel_assinatura_nome,
    responsavelPosto: config.responsavel_assinatura_posto,
    dataEmissao: dataPorExtenso(new Date()),
    registro,
  };
}
