import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

interface Props {
  value: string;
  onChange: (v: string) => void;
  lista: string[];
  /** true (ex.: 3º CAOS): digita o nome da matéria (com sugestões das já lançadas). */
  livre?: boolean;
  placeholder?: string;
}

/** Escolha da matéria: lista oficial (CFO) ou texto livre com sugestões (CAOS). */
export function CampoMateria({ value, onChange, lista, livre, placeholder = "Selecione a disciplina" }: Props) {
  const ordenada = [...lista].sort((a, b) => a.localeCompare(b, "pt-BR"));
  if (livre) {
    const id = "sugestoes-materia";
    return (
      <>
        <Input
          list={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Digite o nome da matéria (ex.: Direito Penal Militar)"
        />
        <datalist id={id}>
          {ordenada.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </>
    );
  }
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {ordenada.map((m) => (
          <SelectItem key={m} value={m}>
            {m}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
