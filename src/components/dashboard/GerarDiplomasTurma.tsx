import { useState } from "react";
import JSZip from "jszip";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Loader2, FileText } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { usePermissoesTurma } from "@/hooks/usePermissoesTurma";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/lib/supabaseClient";
import { useConfiguracaoTurma, useTurma } from "@/contexts/TurmaContext";
import { gerarDiplomaDocxBlob, nomeArquivoDiploma, baixarBlobDiploma } from "@/utils/exportDiploma";
import { buscarRegistrosDiplomaTurma, montarDadosDiploma } from "@/utils/registroDiploma";

/**
 * Admin: gera os diplomas de TODOS os concluintes da turma em foco, num único
 * .zip (um .docx por aluno), com o registro (nº, livro, folha, processo)
 * preenchido. Bloqueia, listando os nomes, se algum concluinte estiver sem a
 * matrícula da Academia. Tudo escopado pela turma em foco.
 */
export function GerarDiplomasTurma() {
  const { config } = useConfiguracaoTurma();
  const { refetch } = useTurma();
  const { podeEditarNotas } = usePermissoesTurma(config.id ?? null);
  const turmaCfg = config as any;
  const [ano, setAno] = useState<string>(String(turmaCfg.ano_registro_diploma ?? new Date().getFullYear()));
  const [processo, setProcesso] = useState<string>(String(turmaCfg.processo_registro_diploma ?? "001"));
  const [salvandoCfg, setSalvandoCfg] = useState(false);
  const [gerando, setGerando] = useState(false);
  const [progresso, setProgresso] = useState("");

  async function salvarConfig() {
    const anoNum = parseInt(ano, 10);
    if (!config.id || !Number.isFinite(anoNum) || anoNum < 2000 || anoNum > 2100 || !processo.trim()) {
      toast({ title: "Informe um ano válido (ex: 2026) e o número do processo (ex: 001)", variant: "destructive" });
      return;
    }
    setSalvandoCfg(true);
    const { error } = await supabase
      .from("turmas")
      .update({ ano_registro_diploma: anoNum, processo_registro_diploma: processo.trim() })
      .eq("id", config.id);
    setSalvandoCfg(false);
    if (error) {
      toast({ title: "Não foi possível salvar", description: error.message, variant: "destructive" });
      return;
    }
    await refetch();
    toast({ title: "Ano e processo salvos para esta turma" });
  }

  async function gerar(forcarFolhas: boolean) {
    if (!config.id) return;
    if (
      forcarFolhas &&
      !window.confirm(
        "Recalcular as folhas muda a numeração de TODOS os concluintes (ordem alfabética atual). Diplomas já impressos com a numeração antiga ficarão diferentes. Continuar?"
      )
    )
      return;
    setGerando(true);
    try {
      setProgresso("Calculando registros...");
      const { registros, erro } = await buscarRegistrosDiplomaTurma(config.id, forcarFolhas);
      if (erro) {
        toast({ title: "Não foi possível calcular os registros", description: erro, variant: "destructive" });
        return;
      }
      if (registros.length === 0) {
        toast({ title: "Nenhum concluinte encontrado nesta turma", variant: "destructive" });
        return;
      }
      const semMatricula = registros.filter((r) => !r.matricula);
      if (semMatricula.length > 0) {
        toast({
          title: `${semMatricula.length} aluno(s) sem matrícula da Academia`,
          description: "Cadastre a matrícula antes de gerar: " + semMatricula.map((r) => r.nome).join("; "),
          variant: "destructive",
        });
        return;
      }

      const zip = new JSZip();
      let i = 0;
      for (const r of registros) {
        i++;
        setProgresso(`Gerando ${i} de ${registros.length}...`);
        const dados = await montarDadosDiploma(r.alunoId, config, {
          numero: r.numero,
          folha: r.folha,
          ano: r.ano,
          processo: r.processo,
        });
        if (!dados) {
          toast({ title: `Falha ao carregar os dados de ${r.nome}`, variant: "destructive" });
          return;
        }
        const nome = `${String(r.folha).padStart(2, "0")}_${nomeArquivoDiploma(dados)}`;
        zip.file(nome, await gerarDiplomaDocxBlob(dados));
      }
      setProgresso("Compactando...");
      const blob = await zip.generateAsync({ type: "blob" });
      baixarBlobDiploma(blob, `diplomas_${config.nome_turma}`.replace(/\s+/g, "_") + ".zip");
      toast({ title: `${registros.length} diplomas gerados` });
    } catch (e: any) {
      toast({ title: "Erro ao gerar os diplomas", description: String(e?.message ?? e), variant: "destructive" });
    } finally {
      setGerando(false);
      setProgresso("");
    }
  }

  // Só quem está autorizado a editar esta turma (mesma regra do banco) vê esta área.
  if (!podeEditarNotas) return null;

  return (
    <Card>
      <CardContent className="p-4 flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-[220px]">
          <p className="font-semibold">Diplomas da turma</p>
          <p className="text-xs text-muted-foreground">
            Gera o diploma (.docx) de todos os concluintes de {config.nome_turma} num único .zip, com o registro
            preenchido (folha pela ordem alfabética). Para um aluno só, abra o aluno no ranking e use "Gerar Diploma".
          </p>
        </div>
        <Button onClick={() => gerar(false)} disabled={gerando}>
          {gerando ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <FileText className="w-4 h-4 mr-1" />}
          {gerando ? progresso : "Gerar todos os diplomas (.zip)"}
        </Button>
        <Button variant="outline" size="sm" onClick={() => gerar(true)} disabled={gerando}>
          Recalcular folhas e gerar
        </Button>
        <div className="w-full flex flex-wrap items-end gap-3 border-t pt-3">
          <div>
            <Label className="text-xs">Ano de conclusão (processo)</Label>
            <Input className="w-28" value={ano} onChange={(e) => setAno(e.target.value)} inputMode="numeric" />
          </div>
          <div>
            <Label className="text-xs">Nº do processo</Label>
            <Input className="w-28" value={processo} onChange={(e) => setProcesso(e.target.value)} />
          </div>
          <Button variant="outline" size="sm" onClick={salvarConfig} disabled={salvandoCfg}>
            {salvandoCfg ? "Salvando..." : "Salvar"}
          </Button>
          <p className="text-xs text-muted-foreground">
            Sai assim: Processo nº {processo || "001"}/{ano || "ano"} (Academia) e {processo || "001"}-B/{ano || "ano"} (DEIP).
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
