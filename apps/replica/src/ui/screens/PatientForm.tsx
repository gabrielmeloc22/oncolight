import { newOpId } from "@multi-class-crdt/engine";
import { createPatient, patientProfile, updatePatient } from "@multi-class-crdt/schema-oncolight";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { useProjection, useRecord } from "../../engine-context.js";
import { BackLink } from "../BackLink.js";

type FieldDef = { field: string; label: string; type?: "date" };

// Not `as const` — a per-item union literal would block destructuring `type` in the map below.
const FIELDS: readonly FieldDef[] = [
  { field: "name", label: "Nome do paciente" },
  { field: "recordNumber", label: "Prontuário" },
  { field: "birthDate", label: "Data de nascimento", type: "date" },
  { field: "treatmentStart", label: "Início do tratamento", type: "date" },
  { field: "diagnosis", label: "Diagnóstico" },
  { field: "region", label: "Região" },
  { field: "city", label: "Município de residência" },
  { field: "treatment", label: "Tratamento, droga e dose" },
  { field: "companion", label: "Acompanhante" },
  { field: "kinship", label: "Grau de parentesco" },
  { field: "contact", label: "Contato" },
];

export function PatientForm() {
  const { id } = useParams();
  const record = useRecord();
  const navigate = useNavigate();
  const existing = useProjection(patientProfile(id ?? "__new__"));

  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(FIELDS.map(({ field }) => [field, String(existing?.[field] ?? "")])),
  );

  async function save(ev: React.FormEvent) {
    ev.preventDefault();
    // Only filled and changed fields become an operation — blank means no observation, unchanged means no new fact. Clearing a field has no effect.
    const filled = Object.fromEntries(
      Object.entries(values).filter(([field, v]) => {
        const value = v.trim();
        if (value === "") return false;
        return value !== String(existing?.[field] ?? "");
      }),
    );
    if (id) {
      await record.commit(updatePatient(id, filled));
      navigate(`/patients/${id}`);
    } else {
      const newId = newOpId() as string;
      await record.commit(createPatient(newId, filled));
      navigate(`/patients/${newId}`);
    }
  }

  return (
    <form onSubmit={save} className="space-y-4 p-4">
      {/* Editing came from the patient; creating came from the list. */}
      <BackLink
        to={id ? `/patients/${id}` : "/patients"}
        label={id ? "Voltar para o paciente" : "Voltar para a lista de pacientes"}
      />
      <h1 className="font-display text-2xl">{id ? "Editar paciente" : "Novo paciente"}</h1>

      {FIELDS.map(({ field, label, type }) => (
        <label key={field} className="block text-sm text-text-muted">
          {label}
          <input
            type={type ?? "text"}
            value={values[field] ?? ""}
            onChange={(e) => setValues((v) => ({ ...v, [field]: e.target.value }))}
            className="mt-1 h-11 w-full rounded-xl border border-border px-3 text-text"
          />
        </label>
      ))}

      <button type="submit" className="h-12 w-full rounded-xl bg-brand-500 font-medium text-white">
        Salvar
      </button>
    </form>
  );
}
