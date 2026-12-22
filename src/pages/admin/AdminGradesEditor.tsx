import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useNotasModulo, TabelaModulo, NotaRow } from "@/hooks/useNotasModulo";
import { calcularNotaFinalMulti, parseListaVc, paraNumeroSeguro } from "@/config/formulaNotas";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Loader2, Save, Trash2, PlusCircle } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { useTurma } from "@/contexts/TurmaContext";
import { usePermissoesTurma } from "@/hooks/usePermissoesTurma";
import { CampoMateria } from "@/components/admin/CampoMateria";
import { ImportarDiarioPdf } from "@/pages/admin/ImportarDiarioPdf";
import { normalizarNome, compararNomes } from "@/lib/nomes";

interface AlunoOption {
  id: string;
  nome_completo: string;
}

interface Props {
  tabela: TabelaModulo;
  tituloModulo: string; // ex: "CFO I"
  listaMaterias: string[]; // lista oficial de disciplinas do módulo
  /** 3º CAOS: sem lista oficial — a matéria é digitada e as sugestões vêm das já lançadas. */
  materiasLivres?: boolean;
}

export function AdminGradesEditor({ tabela, tituloModulo, listaMaterias: listaOficial, materiasLivres }: Props) {
  const { rows, loading, error, refetch, salvarNota, excluirNota } = useNotasModulo(tabela);
  // Matéria livre: as "matérias do módulo" são as que já têm nota lançada.
  const listaMaterias = materiasLivres
    ? Array.from(new Set(rows.map((r) => r.materia))).sort((a, b) => a.localeCompare(b, "pt-BR"))
    : listaOficial;
  const { turmaAtualId } = useTurma();
  const { podeEditarNotas } = usePermissoesTurma(turmaAtualId);
  const [alunos, setAlunos] = useState<AlunoOption[]>([]);
  const [edits, setEdits] = useState<
    Record<string, { vc: string; vf: string; nota_final: string; verif2aEpoca: string; media2aEpoca: string }>
  >({});
  const [savingId, setSavingId] = useState<string | null>(null);

  // filtros da tabela "Notas lançadas" — úteis pra conferir um diário
  // recém-importado (filtra pela matéria) ou um aluno específico
  const [filtroMateria, setFiltroMateria] = useState<string>("__todas__");
  const [filtroAluno, setFiltroAluno] = useState("");

  // formulário de novo lançamento
  const [novoAlunoId, setNovoAlunoId] = useState("");
  const [novaMateria, setNovaMateria] = useState("");
  const [novoVc, setNovoVc] = useState(""); // aceita "8, 9, 7.5"
  const [novoVf, setNovoVf] = useState("");
  const [novaFinalManual, setNovaFinalManual] = useState<string | null>(null);
  const [novoVerif2aEpoca, setNovoVerif2aEpoca] = useState("");
  const [novoMedia2aEpoca, setNovoMedia2aEpoca] = useState("");
  const [salvandoNovo, setSalvandoNovo] = useState(false);

  useEffect(() => {
    if (!turmaAtualId) return;
    const colunaMatricula = `matriculado_${tabela.replace("notas_", "")}`;
    // Não filtramos por role="aluno" — um admin/desenvolvedor que também é
    // cadete matriculado (ex: o próprio criador do sistema) deve poder
    // receber lançamento de nota igual a qualquer outro aluno.
    supabase
      .from("profiles")
      .select("id, nome_completo")
      .eq("turma_id", turmaAtualId)
      .eq(colunaMatricula, true)
      .order("nome_completo")
      .then(({ data }) =>
        setAlunos([...(data ?? [])].sort((a, b) => compararNomes(a.nome_completo, b.nome_completo)))
      );
  }, [turmaAtualId, tabela]);

  const novaFinalCalculada = calcularNotaFinalMulti(
    parseListaVc(novoVc),
    paraNumeroSeguro(novoVf),
    novaMateria
  );
  const novaFinalExibida = novaFinalManual ?? (novaFinalCalculada !== null ? String(novaFinalCalculada) : "");

  function getEdicao(row: NotaRow) {
    return (
      edits[row.id] ?? {
        vc: (row.vc_lista ?? []).join(", "),
        vf: row.vf !== null ? String(row.vf) : "",
        nota_final: row.nota_final !== null ? String(row.nota_final) : "",
        verif2aEpoca: row.verif_2a_epoca !== null ? String(row.verif_2a_epoca) : "",
        media2aEpoca: row.media_2a_epoca !== null ? String(row.media_2a_epoca) : "",
      }
    );
  }

  function handleVcVfChange(row: NotaRow, field: "vc" | "vf", value: string) {
    const atual = getEdicao(row);
    const atualizado = { ...atual, [field]: value };
    const calculada = calcularNotaFinalMulti(
      parseListaVc(atualizado.vc),
      paraNumeroSeguro(atualizado.vf),
      row.materia
    );
    atualizado.nota_final = calculada !== null ? String(calculada) : atualizado.nota_final;
    setEdits((prev) => ({ ...prev, [row.id]: atualizado }));
  }

  function handleNotaFinalManual(row: NotaRow, value: string) {
    const atual = getEdicao(row);
    setEdits((prev) => ({ ...prev, [row.id]: { ...atual, nota_final: value } }));
  }

  function handle2aEpocaChange(row: NotaRow, field: "verif2aEpoca" | "media2aEpoca", value: string) {
    const atual = getEdicao(row);
    setEdits((prev) => ({ ...prev, [row.id]: { ...atual, [field]: value } }));
  }

  async function handleSalvarLinha(row: NotaRow) {
    setSavingId(row.id);
    const e = getEdicao(row);
    const { error } = await salvarNota({
      aluno_id: row.aluno_id,
      materia: row.materia,
      vc_lista: parseListaVc(e.vc),
      vf: paraNumeroSeguro(e.vf),
      nota_final: paraNumeroSeguro(e.nota_final),
      verif_2a_epoca: paraNumeroSeguro(e.verif2aEpoca),
      media_2a_epoca: paraNumeroSeguro(e.media2aEpoca),
    });
    setSavingId(null);
    if (error) {
      toast({ title: "Erro ao salvar", description: error, variant: "destructive" });
    } else {
      toast({ title: "Nota atualizada com sucesso" });
      setEdits((prev) => {
        const { [row.id]: _removed, ...rest } = prev;
        return rest;
      });
    }
  }

  async function handleExcluir(id: string) {
    const { error } = await excluirNota(id);
    if (error) {
      toast({ title: "Erro ao excluir", description: error, variant: "destructive" });
    } else {
      toast({ title: "Registro excluído" });
    }
  }

  // Linhas da tabela "Notas lançadas" depois dos filtros. Quando há filtro por
  // matéria, os alunos ficam em ordem alfabética. A busca por nome ignora
  // acentos e maiúsculas/minúsculas.
  const materiaFiltrada = filtroMateria !== "__todas__";
  const buscaNormalizada = normalizarNome(filtroAluno);
  const linhasFiltradas = rows
    .filter((row) => !materiaFiltrada || row.materia === filtroMateria)
    .filter((row) =>
      buscaNormalizada === "" ? true : normalizarNome(row.aluno_nome).includes(buscaNormalizada)
    );
  if (materiaFiltrada) {
    linhasFiltradas.sort((a, b) => compararNomes(a.aluno_nome ?? "", b.aluno_nome ?? ""));
  }
  const filtroAtivo = materiaFiltrada || buscaNormalizada !== "";
  const idsComNota = new Set(linhasFiltradas.map((r) => r.aluno_id));
  const qtdAlunosComNota = idsComNota.size;
  const qtdSemNota = alunos.filter((a) => !idsComNota.has(a.id)).length;

  async function handleNovoLancamento() {
    if (!novoAlunoId || !novaMateria) {
      toast({ title: "Selecione o aluno e a matéria", variant: "destructive" });
      return;
    }
    setSalvandoNovo(true);
    const { error } = await salvarNota({
      aluno_id: novoAlunoId,
      materia: novaMateria,
      vc_lista: parseListaVc(novoVc),
      vf: paraNumeroSeguro(novoVf),
      nota_final: paraNumeroSeguro(novaFinalExibida),
      verif_2a_epoca: paraNumeroSeguro(novoVerif2aEpoca),
      media_2a_epoca: paraNumeroSeguro(novoMedia2aEpoca),
    });
    setSalvandoNovo(false);
    if (error) {
      toast({ title: "Erro ao lançar nota", description: error, variant: "destructive" });
    } else {
      toast({ title: "Nota lançada com sucesso" });
      setNovaMateria("");
      setNovoVc("");
      setNovoVf("");
      setNovaFinalManual(null);
      setNovoVerif2aEpoca("");
      setNovoMedia2aEpoca("");
    }
  }

  return (
    <div className="space-y-6">
      {!podeEditarNotas && (
        <div className="rounded-md border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-warning-foreground">
          Você não tem permissão para editar notas desta turma agora (turma finalizada, ou você
          não é o administrador oficial dela).
        </div>
      )}
      <Card className="border-primary/30">
        <CardHeader className="flex flex-row items-center justify-between flex-wrap gap-2">
          <CardTitle className="text-lg flex items-center gap-2">
            <PlusCircle className="w-5 h-5 text-primary" />
            Lançar nova nota — {tituloModulo}
          </CardTitle>
          <ImportarDiarioPdf
            tabela={tabela}
            listaMaterias={listaMaterias}
            materiaLivre={materiasLivres}
            salvarNota={salvarNota}
            onImportado={(materiaImportada) => {
              refetch();
              setFiltroMateria(materiaImportada);
              setFiltroAluno("");
            }}
          />
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-8 gap-3 items-end">
            <div className="md:col-span-2 space-y-1">
              <Label>Aluno</Label>
              <Select value={novoAlunoId} onValueChange={setNovoAlunoId}>
                <SelectTrigger>
                  <SelectValue placeholder="Selecione o cadete" />
                </SelectTrigger>
                <SelectContent>
                  {alunos.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.nome_completo}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="md:col-span-2 space-y-1">
              <Label>Matéria</Label>
              <CampoMateria value={novaMateria} onChange={setNovaMateria} lista={listaMaterias} livre={materiasLivres} />
            </div>
            <div className="space-y-1">
              <Label>VC (1 ou mais, separe por vírgula)</Label>
              <Input placeholder="ex: 8, 9, 7.5" value={novoVc} onChange={(e) => setNovoVc(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>VF</Label>
              <Input type="number" step="0.0001" value={novoVf} onChange={(e) => setNovoVf(e.target.value)} />
            </div>
            <div className="md:col-span-2 space-y-1">
              <Label>Nota final (automática)</Label>
              <Input
                type="number"
                step="0.0001"
                value={novaFinalExibida}
                onChange={(e) => setNovaFinalManual(e.target.value)}
                className="font-semibold"
              />
            </div>
            <div className="space-y-1">
              <Label>Verif. 2ª Época (opcional)</Label>
              <Input
                type="number"
                step="0.0001"
                value={novoVerif2aEpoca}
                onChange={(e) => setNovoVerif2aEpoca(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label>Média 2ª Época (opcional)</Label>
              <Input
                type="number"
                step="0.0001"
                value={novoMedia2aEpoca}
                onChange={(e) => setNovoMedia2aEpoca(e.target.value)}
              />
            </div>
            <div className="md:col-span-8 flex justify-end">
              <Button onClick={handleNovoLancamento} disabled={!podeEditarNotas || salvandoNovo}>
                {salvandoNovo ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Save className="w-4 h-4 mr-2" />}
                Lançar nota
              </Button>
            </div>
          </div>
          <p className="text-xs text-muted-foreground mt-3">
            A nota final é calculada automaticamente: média das VCs lançadas, combinada com a VF.
            Se houver mais de uma verificação contínua, digite todas separadas por vírgula (ex: "8, 9, 7.5").
            Você pode digitar manualmente por cima do valor calculado, se precisar de uma exceção.
          </p>
        </CardContent>
      </Card>

      <Card className="border-primary/30">
        <CardHeader>
          <CardTitle className="text-lg">Notas lançadas — {tituloModulo}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-4">
            <div className="space-y-1">
              <Label className="text-xs">Filtrar por matéria</Label>
              <Select value={filtroMateria} onValueChange={setFiltroMateria}>
                <SelectTrigger className="h-9">
                  <SelectValue placeholder="Todas as matérias" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__todas__">Todas as matérias</SelectItem>
                  {listaMaterias.map((m) => (
                    <SelectItem key={m} value={m}>
                      {m}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Buscar aluno</Label>
              <Input
                className="h-9"
                placeholder="Digite o nome do aluno..."
                value={filtroAluno}
                onChange={(e) => setFiltroAluno(e.target.value)}
              />
            </div>
          </div>
          {filtroAtivo && !loading && !error && (
            <p className="text-sm font-medium mb-3">
              {qtdAlunosComNota} {qtdAlunosComNota === 1 ? "aluno com nota lançada" : "alunos com nota lançada"}
              {materiaFiltrada && buscaNormalizada === "" && alunos.length > 0 && (
                <span className="text-muted-foreground font-normal">
                  {" "}
                  de {alunos.length} matriculados
                  {qtdSemNota > 0 && ` (faltam ${qtdSemNota})`}
                </span>
              )}
              {linhasFiltradas.length !== qtdAlunosComNota && (
                <span className="text-muted-foreground font-normal"> · {linhasFiltradas.length} lançamentos</span>
              )}
            </p>
          )}
          {loading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="w-6 h-6 animate-spin text-primary" />
            </div>
          ) : error ? (
            <p className="text-destructive text-sm">{error}</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Aluno</TableHead>
                    <TableHead>Matéria</TableHead>
                    <TableHead className="w-40">VC (separe por vírgula)</TableHead>
                    <TableHead className="w-28">VF</TableHead>
                    <TableHead className="w-28">Nota final</TableHead>
                    <TableHead className="w-28">Verif. 2ª Época</TableHead>
                    <TableHead className="w-28">Média 2ª Época</TableHead>
                    <TableHead className="w-24 text-right">Ações</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {linhasFiltradas.map((row) => {
                    const e = getEdicao(row);
                    return (
                      <TableRow key={row.id}>
                        <TableCell className="font-medium">{row.aluno_nome ?? row.aluno_id}</TableCell>
                        <TableCell>{row.materia}</TableCell>
                        <TableCell>
                          <Input
                            placeholder="ex: 8, 9"
                            value={e.vc}
                            onChange={(ev) => handleVcVfChange(row, "vc", ev.target.value)}
                            className="h-8"
                          />
                        </TableCell>
                        <TableCell>
                          <Input
                            type="number"
                            step="0.0001"
                            value={e.vf}
                            onChange={(ev) => handleVcVfChange(row, "vf", ev.target.value)}
                            className="h-8"
                          />
                        </TableCell>
                        <TableCell>
                          <Input
                            type="number"
                            step="0.0001"
                            value={e.nota_final}
                            onChange={(ev) => handleNotaFinalManual(row, ev.target.value)}
                            className="h-8 font-semibold"
                          />
                        </TableCell>
                        <TableCell>
                          <Input
                            type="number"
                            step="0.0001"
                            value={e.verif2aEpoca}
                            onChange={(ev) => handle2aEpocaChange(row, "verif2aEpoca", ev.target.value)}
                            className="h-8"
                          />
                        </TableCell>
                        <TableCell>
                          <Input
                            type="number"
                            step="0.0001"
                            value={e.media2aEpoca}
                            onChange={(ev) => handle2aEpocaChange(row, "media2aEpoca", ev.target.value)}
                            className="h-8"
                          />
                        </TableCell>
                        <TableCell className="text-right space-x-1">
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => handleSalvarLinha(row)}
                            disabled={!podeEditarNotas || savingId === row.id}
                            title="Salvar"
                          >
                            {savingId === row.id ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                              <Save className="w-4 h-4 text-success" />
                            )}
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => handleExcluir(row.id)}
                            disabled={!podeEditarNotas}
                            title="Excluir"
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
          )}
        </CardContent>
      </Card>
    </div>
  );
}
