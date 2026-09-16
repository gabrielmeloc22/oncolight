import { ageAt, type PatientSummary, patientList } from "@multi-class-crdt/schema-oncolight";
import { Plus, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useProjection } from "../../engine-context.js";

// unresolved is a bucket for patients whose status this replica can't read as a declared value — without it they'd vanish from every screen.
const FILTERS = [
  { key: "in_treatment", label: "Em tratamento" },
  { key: "completed", label: "Finalizados" },
  { key: "deceased", label: "Óbitos" },
  { key: "unresolved", label: "Situação não reconhecida" },
] as const;

const COLOR: Record<string, string> = {
  in_treatment: "bg-status-treatment/10 text-status-treatment",
  completed: "bg-status-completed/10 text-status-completed",
  deceased: "bg-status-deceased/10 text-status-deceased",
  unresolved: "bg-status-unresolved/10 text-status-unresolved",
};

export function PatientList() {
  const patients = useProjection(patientList);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<string>("in_treatment");
  const today = useMemo(() => new Date(), []);

  const visible = patients.filter(
    (p) =>
      p.status === status &&
      p.name.toLocaleLowerCase("pt-BR").includes(search.toLocaleLowerCase("pt-BR")),
  );

  return (
    <div className="p-4">
      <header className="mb-4 flex items-center justify-between">
        <h1 className="font-display text-2xl">Pacientes</h1>
        <Link
          to="/patients/new"
          aria-label="Novo paciente"
          className="flex h-10 w-10 items-center justify-center rounded-full bg-brand-500 text-white"
        >
          <Plus className="h-5 w-5" aria-hidden />
        </Link>
      </header>

      <div className="relative mb-3">
        <Search className="absolute left-3 top-3 h-4 w-4 text-text-muted" aria-hidden />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar paciente..."
          aria-label="Buscar paciente"
          className="h-10 w-full rounded-xl border border-border pl-9 pr-3"
        />
      </div>

      <div className="mb-4 flex gap-2 overflow-x-auto">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            onClick={() => setStatus(f.key)}
            className={`whitespace-nowrap rounded-full px-4 py-2 text-sm ${
              status === f.key ? "bg-brand-500 text-white" : "bg-surface text-text-muted"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      <ul className="space-y-2">
        {visible.map((p) => (
          <li key={p.id}>
            <Card patient={p} today={today} />
          </li>
        ))}
      </ul>

      {visible.length === 0 && (
        <p className="mt-10 text-center text-sm text-text-muted">Nenhum paciente aqui.</p>
      )}
    </div>
  );
}

function Card({ patient, today }: { patient: PatientSummary; today: Date }) {
  const age = ageAt(patient.birthDate, today);
  return (
    <Link
      to={`/patients/${patient.id}`}
      className="block rounded-card border border-border bg-surface p-4"
    >
      <p className="font-medium">{patient.name}</p>
      <p className="text-sm text-text-muted">
        {age !== undefined ? `${age} anos - ` : ""}
        {patient.diagnosis}
      </p>
      <div className="mt-2 flex items-center gap-2">
        <span className={`rounded-full px-2 py-0.5 text-xs ${COLOR[patient.status]}`}>
          {FILTERS.find((f) => f.key === patient.status)?.label}
        </span>
        <span className="text-xs text-text-muted">{`${patient.sessions} sessões`}</span>
      </div>
    </Link>
  );
}
