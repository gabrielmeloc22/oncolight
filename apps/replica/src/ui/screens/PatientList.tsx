import { ageAt, type PatientSummary, patientList } from "@multi-class-crdt/schema-oncolight";
import { ChevronRight, Plus, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { initialsOf } from "../../content/team.js";
import { useProjection } from "../../engine-context.js";
import { ScreenHeader } from "../ScreenHeader.js";

// unresolved is a bucket for patients whose status this replica can't read as a declared value — without it they'd vanish from every screen.
const FILTERS = [
  { key: "in_treatment", label: "Em tratamento" },
  { key: "completed", label: "Finalizados" },
  { key: "deceased", label: "Óbitos" },
  { key: "unresolved", label: "Situação não reconhecida" },
] as const;

const COLOR: Record<string, string> = {
  in_treatment: "bg-status-treatment-soft text-status-treatment",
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
    <div>
      <ScreenHeader
        title="Pacientes"
        actions={
          <Link
            to="/patients/new"
            aria-label="Novo paciente"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-500 text-white"
          >
            <Plus className="h-5 w-5" aria-hidden />
          </Link>
        }
      />

      <div className="border-border-subtle border-b bg-surface px-5 pb-4">
        <div className="relative">
          <Search
            className="-translate-y-1/2 absolute top-1/2 left-3 h-4 w-4 text-text-muted"
            aria-hidden
          />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar paciente..."
            aria-label="Buscar paciente"
            className="h-11 w-full rounded-[14px] border border-border bg-surface-muted pr-3 pl-9 placeholder:text-text-placeholder"
          />
        </div>

        <div className="mt-4 flex gap-2 overflow-x-auto">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setStatus(f.key)}
              aria-current={status === f.key}
              className={`shrink-0 whitespace-nowrap rounded-full px-4 py-2 font-medium text-sm leading-5 ${
                status === f.key ? "bg-brand-500 text-white" : "bg-border-subtle text-text-soft"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="px-5 py-4">
        <Link
          to="/patients/new"
          className="flex items-center justify-center gap-2 rounded-2xl border-[1.788px] border-brand-200 border-dashed bg-brand-50/50 py-3 font-medium text-brand-700 text-sm leading-5"
        >
          <Plus className="h-4 w-4" aria-hidden />
          Novo paciente
        </Link>

        <ul className="mt-4 space-y-3">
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
    </div>
  );
}

function Card({ patient, today }: { patient: PatientSummary; today: Date }) {
  const age = ageAt(patient.birthDate, today);
  return (
    <Link
      to={`/patients/${patient.id}`}
      className="flex items-center gap-3 rounded-2xl border border-border-subtle bg-surface p-4"
    >
      <span
        aria-hidden
        className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-brand-150 font-medium text-base text-brand-700 leading-6"
      >
        {initialsOf(patient.name)}
      </span>

      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-sm text-text leading-5">
          {patient.name}
        </span>
        <span className="block truncate pt-0.5 font-medium text-text-muted text-xs leading-4">
          {age !== undefined ? `${age} anos · ` : ""}
          {patient.diagnosis}
        </span>
        <span className="flex items-center gap-2 pt-2">
          <span
            className={`rounded-full px-2 py-0.5 font-medium text-[10px] leading-[15px] ${COLOR[patient.status]}`}
          >
            {FILTERS.find((f) => f.key === patient.status)?.label}
          </span>
          <span className="font-medium text-[10px] text-text-faint leading-[15px]">
            {`${patient.sessions} sessões`}
          </span>
        </span>
      </span>

      <ChevronRight className="h-4 w-4 shrink-0 text-text-muted" aria-hidden />
    </Link>
  );
}
