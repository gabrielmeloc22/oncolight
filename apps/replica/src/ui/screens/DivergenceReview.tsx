import {
  type CorrectionDivergence,
  type DivergenceCandidate,
  type DivergenceReviewRow,
  divergenceReview,
  type ValueDivergence,
  updatePatient,
} from "@multi-class-crdt/schema-oncolight";
import { useState } from "react";
import { useProjection, useRecord } from "../../engine-context.js";
import { BackLink } from "../BackLink.js";
import { patientFieldLabel } from "../patient-fields.js";

// A recorded death is absorbing (see schema.ts); a button offering to "choose away"
// an óbito would misrepresent what resolving actually does.
const STATUS_EXPLANATION =
  "Um óbito registrado não é substituído por escrita posterior. Somente uma retratação " +
  "explícita desfaz esse registro, e ela fica visível no histórico do paciente.";

// Two corrections of the same operation read as a different situation than two
// competing values, and need their own review design — not built here.
const CORRECTION_EXPLANATION =
  "Duas pessoas corrigiram o mesmo registro de formas diferentes. Esta tela ainda não " +
  "permite escolher entre elas; reveja o histórico do paciente para decidir.";

function formatWhen(at: number): string {
  return new Date(at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

function rowKey(row: DivergenceReviewRow): string {
  return row.kind === "value" ? `${row.entity.id}:${row.field}` : `${row.entity.id}:${row.target}`;
}

function rowTitle(row: DivergenceReviewRow): string {
  const subject = row.kind === "value" ? patientFieldLabel(row.field) : "Correção de registro";
  return `${row.patientName} · ${subject}`;
}

export function DivergenceReview() {
  const rows = useProjection(divergenceReview);

  return (
    <div>
      <header className="rounded-b-3xl bg-gradient-to-br from-brand-400 via-brand-500 to-brand-700 p-5 pt-14 text-white">
        <BackLink to="/sync" label="Voltar para a sincronização" onBrand />
        <h1 className="font-display text-2xl">Divergências</h1>
      </header>

      <section className="space-y-3 p-4">
        {rows.length === 0 ? (
          <p className="text-sm text-text-muted">Nenhuma divergência aguardando revisão.</p>
        ) : (
          <ul className="space-y-3">
            {rows.map((row) => (
              <DivergenceRow key={rowKey(row)} row={row} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function DivergenceRow({ row }: { readonly row: DivergenceReviewRow }) {
  const [open, setOpen] = useState(false);

  return (
    <li className="rounded-card border border-border bg-surface p-3">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between gap-2 text-left text-sm"
      >
        <span>{rowTitle(row)}</span>
        <span className="text-text-muted">{open ? "Ocultar" : "Ver"}</span>
      </button>

      {open &&
        (row.kind === "correction" ? <CorrectionBody row={row} /> : <ValueBody row={row} />)}
    </li>
  );
}

function CandidateInfo({ candidate }: { readonly candidate: DivergenceCandidate }) {
  return (
    <p className="text-xs text-text-muted">
      {candidate.actor} · Aparelho {candidate.replica} · {formatWhen(candidate.at)}
    </p>
  );
}

function CorrectionBody({ row }: { readonly row: CorrectionDivergence }) {
  return (
    <div className="mt-3 space-y-2">
      <p className="text-sm text-text-muted">{CORRECTION_EXPLANATION}</p>
      <ul className="space-y-2">
        {row.candidates.map((c) => (
          <li key={c.opId} className="rounded-xl border border-border p-2">
            <p className="text-sm text-text">{String(c.value)}</p>
            <CandidateInfo candidate={c} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function ValueBody({ row }: { readonly row: ValueDivergence }) {
  const record = useRecord();
  const [customValue, setCustomValue] = useState("");
  const readOnly = row.field === "status";
  const label = patientFieldLabel(row.field);

  async function resolve(value: string) {
    await record.commit(updatePatient(row.entity.id, { [row.field]: value }));
  }

  return (
    <div className="mt-3 space-y-2">
      {readOnly && <p className="text-sm text-text-muted">{STATUS_EXPLANATION}</p>}
      <ul className="space-y-2">
        {row.candidates.map((c) => (
          <li key={c.opId} className="rounded-xl border border-border p-2">
            <p className="text-sm text-text">
              {String(c.value)}
              {c.displayed && (
                <span className="ml-2 rounded-full border border-border bg-surface-muted px-2 py-0.5 text-xs text-text-muted">
                  Exibido
                </span>
              )}
            </p>
            <CandidateInfo candidate={c} />
            {!readOnly && (
              <button
                type="button"
                onClick={() => void resolve(String(c.value))}
                className="mt-1 text-xs text-brand-600"
              >
                Manter este
              </button>
            )}
          </li>
        ))}
      </ul>

      {!readOnly && (
        <form
          onSubmit={(ev) => {
            ev.preventDefault();
            void resolve(customValue);
          }}
          className="flex gap-2"
        >
          <input
            value={customValue}
            onChange={(ev) => setCustomValue(ev.target.value)}
            aria-label={`Novo valor para ${label}`}
            className="h-9 flex-1 rounded-lg border border-border px-2 text-sm text-text"
          />
          <button
            type="submit"
            className="whitespace-nowrap rounded-lg border border-border px-3 text-sm text-text"
          >
            Escrever outro valor
          </button>
        </form>
      )}
    </div>
  );
}
