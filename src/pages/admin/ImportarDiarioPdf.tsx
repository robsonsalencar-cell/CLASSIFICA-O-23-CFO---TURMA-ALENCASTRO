import { useState } from "react";
import { supabase, extrairMensagemErroEdgeFunction } from "@/lib/supabaseClient";
import { calcularNotaFinalMulti, parseListaVc, paraNumeroSeguro } from "@/config/formulaNotas";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CampoMateria } from "@/components/admin/CampoMateria";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Loader2, FileUp, CheckCircle2, AlertTriangle, Trash2, Pencil, X } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { TabelaModulo } from "@/hooks/useNotasModulo";
import { useTurma } from "@/contexts/TurmaContext";
import { normalizarNome, compararNomes } from "@/lib/nomes";

interface AlunoExtraido {
  nome: string;
  vc_lista: number[];
  vf: number | null;
  aluno_id: string | null;
  encontrado: boolean;
  chave: string; // id estável da linha na prévia (para remover/editar sem confundir linhas)
  trocando?: boolean; // true enquanto o admin está escolhendo outro aluno para a linha
}

interface AlunoOpcao {
  id: string;
  nome_completo: string;
}

interface Props {
  tabela: TabelaModulo;
  listaMaterias: string[];
  /** 3º CAOS: matéria digitada livremente (sem lista oficial). */
  materiaLivre?: boolean;
  salvarNota: (params: {
    aluno_id: string;
    materia: string;
    vc_lista?: number[] | null;
    vf?: number | null;
    nota_final?: number | null;
  }) => Promise<{ error: string | null }>;
  onImportado?: (materiaImportada: string) => void;
}

// Recebe o que a Edge Function devolveu e, por segurança, tenta casar de novo
// os nomes que não casaram IGNORANDO acentos/maiúsculas (ex: "RAI KEVIN" com
// "RAÍ KEVIN"). Se dois alunos da turma tiverem nomes iguais sem acento, não
// casa automaticamente (ambíguo) — o admin escolhe manualmente.
interface AlunoBruto {
  nome?: string;
  vc_lista?: number[];
  vf?: number | null;
  aluno_id?: string | null;
  encontrado?: boolean;
}

function prepararAlunos(brutos: AlunoBruto[], turma: AlunoOpcao[]): AlunoExtraido[] {
  const porNome = new Map<string, AlunoOpcao | null>(); // null = ambíguo
  for (const al of turma) {
    const k = normalizarNome(al.nome_completo);
    porNome.set(k, porNome.has(k) ? null : al);
  }
  return brutos.map((a) => {
    let aluno_id: string | null = a.aluno_id ?? null;
    let encontrado = !!a.encontrado && !!aluno_id;
    if (!aluno_id) {
      const achado = porNome.get(normalizarNome(a.nome));
      if (achado) {
        aluno_id = achado.id;
        encontrado = true;
      }
    }
    return {
      nome: a.nome ?? "",
      vc_lista: a.vc_lista ?? [],
      vf: a.vf ?? null,
      aluno_id,
      encontrado,
      chave: crypto.randomUUID(),
    };
  });
}

function paraTexto(vc: number[]) {
  return vc.join(", ");
}

// Pausa entre o processamento de arquivos consecutivos (ex: diário do 1º e
// do 2º pelotão da mesma matéria) para não disparar de novo o limite de
// requisições por minuto da Mistral logo em seguida da primeira chamada.
// 20s porque a conta gratuita vem esgotando a cota rápido com 2 chamadas
// pesadas (OCR de PDF) seguidas, mesmo com a Edge Function já tentando de
// novo sozinha em caso de 429.
const PAUSA_ENTRE_ARQUIVOS_MS = 20000;

// ---- Conferência "a disciplina do PDF é a que foi selecionada?" ----
const SEM_VALOR = new Set(["de", "da", "do", "das", "dos", "e", "i", "ii", "iii", "iv", "v", "cfo", "pdf", "diario", "classe", "copia"]);
function tokensDisciplina(txt: string): Set<string> {
  const t = String(txt ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((w) => w.length > 1 && !SEM_VALOR.has(w) && !/^\d+$/.test(w));
  return new Set(t);
}
function similaridade(a: string, b: string): number {
  const A = tokensDisciplina(a);
  const B = tokensDisciplina(b);
  if (A.size === 0 || B.size === 0) return 0;
  let comuns = 0;
  A.forEach((w) => B.has(w) && comuns++);
  return comuns / Math.min(A.size, B.size);
}

function lerArquivoComoBase64(arquivo: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(",")[1]);
    reader.onerror = reject;
    reader.readAsDataURL(arquivo);
  });
}

const PALAVRAS_MINUSCULAS = new Set(["de", "da", "do", "das", "dos", "e", "em", "a", "o"]);
/** "DIREITO PENAL MILITAR" -> "Direito Penal Militar" */
function formatarNomeMateria(t: string): string {
  return t
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase()
    .split(" ")
    .map((w, i) => (i > 0 && PALAVRAS_MINUSCULAS.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

export function ImportarDiarioPdf({ tabela, listaMaterias, materiaLivre, salvarNota, onImportado }: Props) {
  const { turmaAtualId } = useTurma();
  const [aberto, setAberto] = useState(false);
  const [materia, setMateria] = useState("");
  const [arquivos, setArquivos] = useState<File[]>([]);
  const [processando, setProcessando] = useState(false);
  const [progresso, setProgresso] = useState<{ atual: number; total: number } | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [alunosExtraidos, setAlunosExtraidos] = useState<AlunoExtraido[]>([]);
  const [alunosDaTurma, setAlunosDaTurma] = useState<AlunoOpcao[]>([]);
  const [avisosDisciplina, setAvisosDisciplina] = useState<string[]>([]);
  const [errosSalvamento, setErrosSalvamento] = useState<{ nome: string; erro: string }[]>([]);

  function resetar() {
    setMateria("");
    setArquivos([]);
    setErro(null);
    setAlunosExtraidos([]);
    setAvisosDisciplina([]);
    setErrosSalvamento([]);
    setProgresso(null);
  }

  async function handleProcessar() {
    // CAOS (matéria livre): se a matéria ficar em branco, ela é lida do cabeçalho do PDF.
    const detectarMateria = !!materiaLivre && !materia.trim();
    if ((!materia && !detectarMateria) || arquivos.length === 0) {
      toast({ title: "Selecione a matéria e ao menos um arquivo PDF", variant: "destructive" });
      return;
    }
    if (!turmaAtualId) {
      setErro("Nenhuma turma selecionada.");
      return;
    }
    setProcessando(true);
    setErro(null);

    // Processa os arquivos em SEQUÊNCIA (nunca em paralelo) — cada um é uma
    // turma/pelotão diferente da MESMA matéria (ex: diário do 1º e do 2º
    // pelotão), e chamar a API da Mistral em paralelo só aumenta a chance de
    // bater no limite de requisições por minuto do plano gratuito.
    const todosAlunosExtraidos: AlunoExtraido[] = [];
    const avisos: string[] = [];
    let alunosDaTurmaRecebidos: AlunoOpcao[] = [];
    let materiaEfetiva = materia;

    for (let i = 0; i < arquivos.length; i++) {
      setProgresso({ atual: i + 1, total: arquivos.length });
      try {
        const base64 = await lerArquivoComoBase64(arquivos[i]);

        const { data, error } = await supabase.functions.invoke("processar-diario-pdf", {
          body: { pdf_base64: base64, materia: materiaEfetiva || "a disciplina indicada no cabeçalho do diário", turma_id: turmaAtualId, tabela },
        });

        if (error || (data as any)?.error) {
          setErro(
            `Arquivo "${arquivos[i].name}" (${i + 1} de ${arquivos.length}): ` +
              (await extrairMensagemErroEdgeFunction(error, data))
          );
          setProcessando(false);
          setProgresso(null);
          // Mantém o que já foi extraído dos arquivos anteriores (se houver)
          // em vez de descartar tudo por causa de uma falha no último arquivo.
          if (todosAlunosExtraidos.length > 0) {
            setAlunosExtraidos(todosAlunosExtraidos);
            setAlunosDaTurma(alunosDaTurmaRecebidos);
          }
          return;
        }

        // Confere se o PDF é mesmo da disciplina escolhida (evita lançar o diário de uma
        // matéria como se fosse de outra — o upsert sobrescreveria as notas da errada).
        const discPdf = (data as any).disciplina_no_documento as string | null | undefined;
        if (!materiaEfetiva) {
          if (!discPdf) {
            setErro(`Não consegui ler o nome da disciplina no cabeçalho de "${arquivos[i].name}". Digite o nome da matéria no campo e processe de novo.`);
            setProcessando(false);
            setProgresso(null);
            return;
          }
          materiaEfetiva = formatarNomeMateria(discPdf);
          setMateria(materiaEfetiva);
        } else if (discPdf && similaridade(discPdf, materia) < 0.5) {
          avisos.push(`"${arquivos[i].name}": o cabeçalho do PDF diz "${discPdf}", mas você selecionou "${materia}".`);
        } else if (!discPdf) {
          const nomeArq = arquivos[i].name;
          const escolhida = similaridade(nomeArq, materia);
          const melhor = listaMaterias
            .filter((m) => m !== materia)
            .map((m) => ({ m, s: similaridade(nomeArq, m) }))
            .sort((x, y) => y.s - x.s)[0];
          if (melhor && melhor.s >= 0.5 && melhor.s > escolhida) {
            avisos.push(`"${nomeArq}": o nome do arquivo parece ser de "${melhor.m}", mas você selecionou "${materia}".`);
          }
        }

        alunosDaTurmaRecebidos = (data as any).alunos_da_turma ?? alunosDaTurmaRecebidos;
        todosAlunosExtraidos.push(...prepararAlunos((data as any).alunos ?? [], alunosDaTurmaRecebidos));
      } catch (e: any) {
        setErro(`Arquivo "${arquivos[i].name}" (${i + 1} de ${arquivos.length}): ${String(e)}`);
        setProcessando(false);
        setProgresso(null);
        if (todosAlunosExtraidos.length > 0) {
          setAlunosExtraidos(todosAlunosExtraidos);
          setAlunosDaTurma(alunosDaTurmaRecebidos);
        }
        return;
      }

      // Pausa antes do próximo arquivo (não espera após o último).
      if (i < arquivos.length - 1) {
        await new Promise((r) => setTimeout(r, PAUSA_ENTRE_ARQUIVOS_MS));
      }
    }

    setAvisosDisciplina(avisos);
    setAlunosExtraidos(todosAlunosExtraidos);
    setAlunosDaTurma(alunosDaTurmaRecebidos);
    setProcessando(false);
    setProgresso(null);
  }

  function atualizarLinha(idx: number, patch: Partial<AlunoExtraido>) {
    setAlunosExtraidos((prev) => prev.map((a, i) => (i === idx ? { ...a, ...patch } : a)));
  }

  function removerLinha(chave: string) {
    setAlunosExtraidos((prev) => prev.filter((a) => a.chave !== chave));
  }

  // Alunos da turma em ordem alfabética (para o seletor de "Escolher aluno")
  const alunosOrdenados = [...alunosDaTurma].sort((a, b) => compararNomes(a.nome_completo, b.nome_completo));

  // Alunos matriculados que NÃO apareceram em nenhuma linha da prévia — ajuda
  // a perceber quando a IA deixou um aluno de fora do PDF.
  const idsNaPrevia = new Set(alunosExtraidos.map((a) => a.aluno_id).filter(Boolean));
  const alunosForaDaPrevia = alunosOrdenados.filter((al) => !idsNaPrevia.has(al.id));

  async function handleConfirmar() {
    const semAlunoId = alunosExtraidos.filter((a) => !a.aluno_id);
    if (semAlunoId.length > 0) {
      toast({
        title: "Ainda há alunos sem casamento",
        description: "Selecione manualmente o aluno correto para cada linha em amarelo antes de confirmar.",
        variant: "destructive",
      });
      return;
    }

    if (
      avisosDisciplina.length > 0 &&
      !window.confirm(
        "ATENÇÃO — possível disciplina errada:\n\n" +
          avisosDisciplina.join("\n") +
          "\n\nSe confirmar, as notas de \"" + materia + "\" desses alunos serão SOBRESCRITAS. Deseja continuar mesmo assim?"
      )
    ) {
      return;
    }

    setSalvando(true);
    let sucesso = 0;
    const falhasDetalhadas: { nome: string; erro: string }[] = [];

    for (const a of alunosExtraidos) {
      const nota_final = calcularNotaFinalMulti(a.vc_lista, a.vf, materia);
      const { error } = await salvarNota({
        aluno_id: a.aluno_id!,
        materia,
        vc_lista: a.vc_lista,
        vf: a.vf,
        nota_final,
      });
      if (error) falhasDetalhadas.push({ nome: a.nome, erro: error });
      else sucesso++;
    }

    setSalvando(false);
    setErrosSalvamento(falhasDetalhadas);
    toast({
      title: `Importação concluída: ${sucesso} salvos${
        falhasDetalhadas.length > 0 ? `, ${falhasDetalhadas.length} com erro` : ""
      }`,
      variant: falhasDetalhadas.length > 0 ? "destructive" : undefined,
    });

    // Se houve QUALQUER falha, mantemos o diálogo aberto (mostrando o motivo
    // de cada erro abaixo da tabela) em vez de fechar como se tudo tivesse
    // dado certo — assim dá pra corrigir e tentar salvar de novo sem
    // precisar reprocessar o PDF do zero.
    if (falhasDetalhadas.length === 0) {
      setAberto(false);
      resetar();
    }
    onImportado?.(materia);
  }

  return (
    <>
      <Button variant="outline" onClick={() => setAberto(true)}>
        <FileUp className="w-4 h-4 mr-2" />
        Importar Diário (PDF)
      </Button>

      <Dialog
        open={aberto}
        onOpenChange={(v) => {
          setAberto(v);
          if (!v) resetar();
        }}
      >
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Importar Diário de Classe (PDF)</DialogTitle>
          </DialogHeader>

          {alunosExtraidos.length === 0 ? (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Envie o(s) PDF(s) do diário de classe de UMA matéria. Se a turma estiver dividida
                em mais de um pelotão/sala, selecione os diários de todos eles de uma vez — eles
                serão processados um por um e reunidos na mesma prévia. A IA lê a tabela de notas e
                te mostra uma prévia editável — nada é gravado até você clicar em "Confirmar".
              </p>
              <div className="space-y-1">
                <Label>Matéria deste diário{materiaLivre ? " (opcional — deixe em branco para ler do PDF)" : ""}</Label>
                <CampoMateria value={materia} onChange={setMateria} lista={listaMaterias} livre={materiaLivre} />
              </div>
              <div className="space-y-1">
                <Label>Arquivo(s) PDF {arquivos.length > 1 && `(${arquivos.length} selecionados)`}</Label>
                <Input
                  type="file"
                  accept="application/pdf"
                  multiple
                  onChange={(e) => setArquivos(Array.from(e.target.files ?? []))}
                />
                {arquivos.length > 1 && (
                  <ul className="text-xs text-muted-foreground list-disc list-inside pt-1">
                    {arquivos.map((f, i) => (
                      <li key={i}>{f.name}</li>
                    ))}
                  </ul>
                )}
              </div>
              {processando && progresso && (
                <p className="text-sm text-muted-foreground flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Processando arquivo {progresso.atual} de {progresso.total}
                  {progresso.total > 1 ? " — aguardando entre arquivos para não exceder o limite da IA..." : "..."}
                </p>
              )}
              {erro && <p className="text-sm text-destructive">{erro}</p>}
              <div className="flex justify-end">
                <Button onClick={handleProcessar} disabled={processando}>
                  {processando && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                  Processar {arquivos.length > 1 ? `${arquivos.length} PDFs` : "PDF"}
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Confira os valores extraídos de <strong>{materia}</strong> — corrija o que precisar
                antes de confirmar. Linhas em amarelo não casaram automaticamente com nenhum aluno
                cadastrado; escolha manualmente. Use o lápis para trocar o aluno de uma linha e a
                lixeira para tirar uma nota desta importação.
              </p>
              {avisosDisciplina.length > 0 && (
                <div className="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
                  <strong>Atenção: possível disciplina errada.</strong>
                  <ul className="mt-1 list-disc pl-5">
                    {avisosDisciplina.map((v) => (
                      <li key={v}>{v}</li>
                    ))}
                  </ul>
                  <p className="mt-1">Confirmar sobrescreve as notas de {materia}. Se estiver errado, cancele e escolha a disciplina correta.</p>
                </div>
              )}
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Aluno (extraído do PDF)</TableHead>
                      <TableHead className="w-48">Casamento</TableHead>
                      <TableHead className="w-40">VC (vírgula)</TableHead>
                      <TableHead className="w-24">VF</TableHead>
                      <TableHead className="w-12 text-right">Ações</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {alunosExtraidos.map((a, idx) => {
                      const nomeCasado = alunosDaTurma.find((al) => al.id === a.aluno_id)?.nome_completo;
                      return (
                      <TableRow key={a.chave} className={!a.aluno_id ? "bg-warning/10" : undefined}>
                        <TableCell className="font-medium">
                          <div className="flex items-center gap-1.5">
                            {a.encontrado ? (
                              <CheckCircle2 className="w-4 h-4 text-success shrink-0" />
                            ) : (
                              <AlertTriangle className="w-4 h-4 text-warning shrink-0" />
                            )}
                            {a.nome}
                          </div>
                          {nomeCasado && normalizarNome(nomeCasado) !== normalizarNome(a.nome) && (
                            <div className="text-xs text-muted-foreground pl-5">→ {nomeCasado}</div>
                          )}
                        </TableCell>
                        <TableCell>
                          {a.encontrado && !a.trocando ? (
                            <div className="flex items-center gap-1">
                              <Badge variant="secondary">OK</Badge>
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-7 w-7"
                                title="Trocar o aluno desta linha"
                                onClick={() => atualizarLinha(idx, { trocando: true })}
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </Button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1">
                              <Select
                                value={a.aluno_id ?? ""}
                                onValueChange={(v) =>
                                  atualizarLinha(idx, { aluno_id: v, encontrado: true, trocando: false })
                                }
                              >
                                <SelectTrigger className="h-8 text-xs">
                                  <SelectValue placeholder="Escolher aluno" />
                                </SelectTrigger>
                                <SelectContent>
                                  {alunosOrdenados.map((al) => (
                                    <SelectItem key={al.id} value={al.id}>
                                      {al.nome_completo}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              {a.trocando && (
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  className="h-7 w-7 shrink-0"
                                  title="Cancelar a troca"
                                  onClick={() => atualizarLinha(idx, { trocando: false })}
                                >
                                  <X className="w-3.5 h-3.5" />
                                </Button>
                              )}
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          <Input
                            className="h-8"
                            value={paraTexto(a.vc_lista)}
                            onChange={(e) => atualizarLinha(idx, { vc_lista: parseListaVc(e.target.value) })}
                          />
                        </TableCell>
                        <TableCell>
                          <Input
                            className="h-8"
                            type="number"
                            step="0.0001"
                            value={a.vf ?? ""}
                            onChange={(e) =>
                              atualizarLinha(idx, { vf: paraNumeroSeguro(e.target.value) })
                            }
                          />
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7"
                            title="Remover esta nota da importação"
                            onClick={() => removerLinha(a.chave)}
                          >
                            <Trash2 className="w-4 h-4 text-destructive" />
                          </Button>
                        </TableCell>
                      </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
              {alunosForaDaPrevia.length > 0 && (
                <details className="rounded-md border border-border bg-muted/30 p-3 text-sm">
                  <summary className="cursor-pointer font-medium">
                    {alunosForaDaPrevia.length} aluno(s) matriculado(s) não apareceram neste diário
                  </summary>
                  <p className="text-xs text-muted-foreground mt-2">
                    Se algum deles deveria ter nota, a IA não leu a linha dele no PDF — lance a nota
                    manualmente depois, ou reprocesse o arquivo.
                  </p>
                  <ul className="text-xs mt-1 space-y-0.5 max-h-32 overflow-y-auto list-disc list-inside">
                    {alunosForaDaPrevia.map((al) => (
                      <li key={al.id}>{al.nome_completo}</li>
                    ))}
                  </ul>
                </details>
              )}
              {errosSalvamento.length > 0 && (
                <div className="rounded-md border border-destructive/50 bg-destructive/10 p-3 space-y-1">
                  <p className="text-sm font-semibold text-destructive">
                    {errosSalvamento.length} aluno(s) não foram salvos:
                  </p>
                  <ul className="text-xs text-destructive space-y-0.5 max-h-32 overflow-y-auto">
                    {errosSalvamento.map((f, i) => (
                      <li key={i}>
                        <strong>{f.nome}</strong>: {f.erro}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <DialogFooter>
                <Button variant="outline" onClick={resetar}>
                  Cancelar / Recomeçar
                </Button>
                <Button onClick={handleConfirmar} disabled={salvando}>
                  {salvando && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                  Confirmar e salvar {alunosExtraidos.length} alunos
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
