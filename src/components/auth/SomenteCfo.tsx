import { ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { useConfiguracaoTurma } from "@/contexts/TurmaContext";

/**
 * Páginas exclusivas do CFO (CFO II, CFO III, Classificação Geral). Numa turma
 * de outro tipo (ex.: 3º CAOS, que tem um módulo só) redireciona para a aba de
 * notas da turma. O redirecionamento fica aqui (e não dentro das páginas) para
 * não mudar a ordem dos Hooks quando o admin troca a turma em foco.
 */
export function SomenteCfo({ children }: { children: ReactNode }) {
  const { config } = useConfiguracaoTurma();
  if (config.tipo_curso === "caos") return <Navigate to="/cfo1" replace />;
  return <>{children}</>;
}
