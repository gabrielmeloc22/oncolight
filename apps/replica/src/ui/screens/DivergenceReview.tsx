import { type AmendmentBody, amend, type ReplicaId } from "@multi-class-crdt/engine";
import {
  actorNames,
  type CorrectionCandidate,
  type CorrectionDivergence,
  type DivergenceCandidate,
  type DivergenceReviewRow,
  type DuplicateCandidate,
  type DuplicateRecord,
  decideDistinctPatients,
  decideSamePatient,
  divergenceReview,
  duplicateCandidates,
  updatePatient,
  type ValueDivergence,
} from "@multi-class-crdt/schema-oncolight";
import { useState } from "react";
import { Link } from "react-router";
import { useProjection, useRecord } from "../../engine-context.js";
import { thisReplicaId } from "../../identity.js";
import { BackLink } from "../BackLink.js";
import { patientFieldLabel } from "../patient-fields.js";
import {
  ACCEPTABILITY_LABELS,
  type FieldDef,
  INDICATION_LABELS,
  SESSION_HEADER_FIELDS,
} from "./session/session-fields.js";

// Chosen once, used everywhere a field has nothing recorded — never a bare trailing colon.
const EMPTY_VALUE = "—";

// Keeping one candidate now causally dominates the other, so the divergence clears
// on every replica the same way a value divergence does.
const CORRECTION_EXPLANATION =
  "Duas pessoas corrigiram o mesmo registro de formas diferentes. Escolha qual correção " +
  "deve valer — a outra continua visível no histórico do paciente.";

const DUPLICATE_EXPLANATION =
  "Estes cadastros coincidem num dado que identifica a criança. Compare os dois e diga se " +
  "são a mesma criança. Nada é apagado: as sessões continuam no cadastro em que foram " +
  "registradas, e a decisão pode ser revista depois.";

// Deciding again clears it because the new decision is written with causal knowledge
// of both earlier ones, exactly as keeping a value candidate clears a value divergence.
const DUPLICATE_DISPUTED =
  "Duas pessoas decidiram este par de formas diferentes, sem ter visto a decisão da outra. " +
  "Decidir de novo aqui encerra a divergência.";

function formatWhen(at: number): string {
  return new Date(at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

function rowKey(row: DivergenceReviewRow): string {
  return row.kind === "value" ? `${row.entity.id}:${row.field}` : `${row.entity.id}:${row.target}`;
}

// No patient prefix: the row already sits under that patient's own heading.
function rowTitle(row: DivergenceReviewRow): string {
  return row.kind === "value" ? patientFieldLabel(row.field) : "Correção de registro";
}

type PatientGroup = {
  readonly patientId: string;
  readonly patientName: string;
  readonly rows: readonly DivergenceReviewRow[];
};

// divergenceReview already sorts by patient, so a single pass groups adjacent rows.
function groupByPatient(rows: readonly DivergenceReviewRow[]): PatientGroup[] {
  const groups: { patientId: string; patientName: string; rows: DivergenceReviewRow[] }[] = [];
  for (const row of rows) {
    const last = groups[groups.length - 1];
    if (last && last.patientId === row.patientId) last.rows.push(row);
    else groups.push({ patientId: row.patientId, patientName: row.patientName, rows: [row] });
  }
  return groups;
}

export function DivergenceReview() {
  const rows = useProjection(divergenceReview);
  const candidates = useProjection(duplicateCandidates);
  const groups = groupByPatient(rows);

  return (
    <div>
      <header className="rounded-b-3xl bg-gradient-to-br from-brand-400 via-brand-500 to-brand-700 p-5 pt-14 text-white">
        <BackLink to="/sync" label="Voltar para a sincronização" onBrand />
        <h1 className="font-display text-2xl">Divergências</h1>
      </header>

      {candidates.length > 0 && (
        <section className="space-y-3 p-4 pb-0">
          <h2 className="text-sm text-text-muted">Possíveis cadastros duplicados</h2>
          <p className="text-sm text-text-muted">{DUPLICATE_EXPLANATION}</p>
          <ul className="space-y-3">
            {candidates.map((candidate) => (
              <DuplicateRow key={candidate.key} candidate={candidate} />
            ))}
          </ul>
        </section>
      )}

      <div className="space-y-4 p-4">
        {groups.length === 0 ? (
          <p className="text-sm text-text-muted">Nenhuma divergência aguardando revisão.</p>
        ) : (
          groups.map((group) => (
            <section key={group.patientId}>
              <h2 className="mb-2 text-sm text-text-muted">{group.patientName}</h2>
              <ul className="space-y-3">
                {group.rows.map((row) => (
                  <DivergenceRow key={rowKey(row)} row={row} />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  );
}

// Enough of each record to tell two children apart, labelled as the registration
// form labels them so the wording can never drift from it.
const DUPLICATE_FIELDS = ["recordNumber", "birthDate", "diagnosis", "city"] as const;

function DuplicateCard({ record }: { readonly record: DuplicateRecord }) {
  const values: Record<string, string> = {
    recordNumber: record.recordNumber,
    birthDate: record.birthDate,
    diagnosis: record.diagnosis,
    city: record.city,
  };
  return (
    <div className="rounded-xl border border-border p-2">
      <p className="text-sm text-text">{record.name || EMPTY_VALUE}</p>
      {DUPLICATE_FIELDS.map((field) => (
        <FieldRow
          key={field}
          label={patientFieldLabel(field)}
          value={values[field] || EMPTY_VALUE}
        />
      ))}
      <FieldRow label="Sessões registradas" value={String(record.sessions)} />
      <Link to={`/patients/${record.id}`} className="mt-1 inline-block text-xs text-brand-600">
        Abrir cadastro
      </Link>
    </div>
  );
}

function DuplicateRow({ candidate }: { readonly candidate: DuplicateCandidate }) {
  const record = useRecord();
  const [one, other] = candidate.records;

  return (
    <li className="space-y-2 rounded-card border border-border bg-surface p-3">
      <p className="text-sm text-text">
        {`${patientFieldLabel(candidate.matchedOn)} em comum: ${candidate.matchedValue}`}
      </p>
      {candidate.disputed && <p className="text-sm text-text-muted">{DUPLICATE_DISPUTED}</p>}
      <DuplicateCard record={one} />
      <DuplicateCard record={other} />
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          onClick={() => void record.commit(decideSamePatient(one.id, other.id))}
          className="text-xs text-brand-600"
        >
          Mesma criança
        </button>
        <button
          type="button"
          onClick={() => void record.commit(decideDistinctPatients(one.id, other.id))}
          className="text-xs text-brand-600"
        >
          Crianças diferentes
        </button>
      </div>
    </li>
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

      {open && (row.kind === "correction" ? <CorrectionBody row={row} /> : <ValueBody row={row} />)}
    </li>
  );
}

// The device is legible as one bit even once the actor is named: the same person
// can write from more than one device.
function deviceLabel(replica: ReplicaId): string {
  return replica === thisReplicaId() ? "Este aparelho" : "Outro aparelho";
}

function CandidateInfo({ candidate }: { readonly candidate: DivergenceCandidate }) {
  const names = useProjection(actorNames());
  // An unregistered author falls back to the raw id here, in the screen — the
  // projection only ever reports actors the log actually named.
  const author = names.get(candidate.actor) ?? candidate.actor;
  return (
    <p className="text-xs text-text-muted">
      {author} · {deviceLabel(candidate.replica)} · {formatWhen(candidate.at)}
    </p>
  );
}

// A retraction has no per-field diff, so it can never take part in a combine.
// Session fields are all plain strings, so `!==` is a safe change test.
function sessionChangedFields(
  payload: AmendmentBody,
  original: Readonly<Record<string, unknown>>,
): Set<string> | undefined {
  if (!("replaces" in payload)) return undefined;
  const changed = new Set<string>();
  for (const { field } of SESSION_HEADER_FIELDS) {
    if (field in payload.replaces && payload.replaces[field] !== original[field]) {
      changed.add(field);
    }
  }
  return changed;
}

function differingSessionFields(row: CorrectionDivergence): readonly FieldDef[] {
  const original = row.original.value as Readonly<Record<string, unknown>>;
  const changed = new Set<string>();
  for (const c of row.candidates) {
    for (const field of sessionChangedFields(c.payload, original) ?? []) changed.add(field);
  }
  return SESSION_HEADER_FIELDS.filter((f) => changed.has(f.field));
}

// Well-defined only when every candidate replaces (never a retraction) and no two
// claim the same field — a shared field is a real disagreement, not two edits to merge.
function combinedPayload(row: CorrectionDivergence): Readonly<Record<string, unknown>> | undefined {
  const original = row.original.value as Readonly<Record<string, unknown>>;
  const combined: Record<string, unknown> = { ...original };
  const claimed = new Set<string>();
  for (const c of row.candidates) {
    const changed = sessionChangedFields(c.payload, original);
    if (!changed) return undefined;
    for (const field of changed) {
      if (claimed.has(field)) return undefined;
      claimed.add(field);
    }
    const replaces = (c.payload as { replaces: Record<string, unknown> }).replaces;
    for (const field of changed) combined[field] = replaces[field];
  }
  return combined;
}

// "As duas" only reads correctly at exactly two; any other count needs a plural
// that doesn't commit to a number.
function combineLabel(candidateCount: number): string {
  return candidateCount === 2 ? "Manter as duas" : "Manter todas as correções";
}

function displaySessionValue(field: string, raw: unknown): string {
  if (raw === "" || raw === null || raw === undefined) return EMPTY_VALUE;
  if (field === "acceptability") {
    return ACCEPTABILITY_LABELS[raw as keyof typeof ACCEPTABILITY_LABELS] ?? String(raw);
  }
  if (field === "indication") {
    return INDICATION_LABELS[raw as keyof typeof INDICATION_LABELS] ?? String(raw);
  }
  return String(raw);
}

// One text node, not two — so the label and value are never split apart by markup.
function FieldRow({ label, value }: { readonly label: string; readonly value: string }) {
  return <p className="text-sm text-text">{`${label}: ${value}`}</p>;
}

function SessionCorrectionBody({
  row,
  resolve,
  combine,
}: {
  readonly row: CorrectionDivergence;
  readonly resolve: (candidate: CorrectionCandidate) => Promise<void>;
  readonly combine: (payload: Readonly<Record<string, unknown>>) => Promise<void>;
}) {
  const original = row.original.value as Readonly<Record<string, unknown>>;
  const fields = differingSessionFields(row);
  const combined = combinedPayload(row);

  return (
    <div className="mt-3 space-y-2">
      <p className="text-sm text-text-muted">{CORRECTION_EXPLANATION}</p>
      <div className="rounded-xl border border-border p-2">
        <p className="text-xs text-text-muted">Registro original</p>
        {fields.map(({ field, label }) => (
          <FieldRow key={field} label={label} value={displaySessionValue(field, original[field])} />
        ))}
      </div>
      <ul className="space-y-2">
        {row.candidates.map((c) => (
          <li key={c.opId} className="rounded-xl border border-border p-2">
            <CandidateInfo candidate={c} />
            {"retracts" in c.payload ? (
              <p className="text-sm text-text">{c.payload.retracts.reason}</p>
            ) : (
              fields.map(({ field, label }) => {
                const replaces = (c.payload as { replaces: Record<string, unknown> }).replaces;
                const raw = field in replaces ? replaces[field] : original[field];
                return (
                  <FieldRow key={field} label={label} value={displaySessionValue(field, raw)} />
                );
              })
            )}
            <button
              type="button"
              onClick={() => void resolve(c)}
              className="mt-1 text-xs text-brand-600"
            >
              Manter esta correção
            </button>
          </li>
        ))}
      </ul>
      {combined && (
        <button
          type="button"
          onClick={() => void combine(combined)}
          className="text-xs text-brand-600"
        >
          {combineLabel(row.candidates.length)}
        </button>
      )}
    </div>
  );
}

// No known field-label set for this shape (an instrument's payload, not the session
// header) — `value` is already a neutral pt-BR summary, never a raw key dump.
function GenericCorrectionBody({
  row,
  resolve,
}: {
  readonly row: CorrectionDivergence;
  readonly resolve: (candidate: CorrectionCandidate) => Promise<void>;
}) {
  return (
    <div className="mt-3 space-y-2">
      <p className="text-sm text-text-muted">{CORRECTION_EXPLANATION}</p>
      <ul className="space-y-2">
        {row.candidates.map((c) => (
          <li key={c.opId} className="rounded-xl border border-border p-2">
            <CandidateInfo candidate={c} />
            <p className="text-sm text-text">{String(c.value)}</p>
            <button
              type="button"
              onClick={() => void resolve(c)}
              className="mt-1 text-xs text-brand-600"
            >
              Manter esta correção
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CorrectionBody({ row }: { readonly row: CorrectionDivergence }) {
  const record = useRecord();

  async function resolve(candidate: CorrectionCandidate) {
    await record.commit([amend(row.entity, row.patientId, row.target, candidate.payload)]);
  }

  // Written now, with causal knowledge of every competitor, so it dominates them all.
  async function combine(payload: Readonly<Record<string, unknown>>) {
    await record.commit([amend(row.entity, row.patientId, row.target, { replaces: payload })]);
  }

  return row.entity.kind === "session" ? (
    <SessionCorrectionBody row={row} resolve={resolve} combine={combine} />
  ) : (
    <GenericCorrectionBody row={row} resolve={resolve} />
  );
}

function ValueBody({ row }: { readonly row: ValueDivergence }) {
  const record = useRecord();
  const [customValue, setCustomValue] = useState("");
  const label = patientFieldLabel(row.field);

  async function resolve(value: string) {
    await record.commit(updatePatient(row.entity.id, { [row.field]: value }));
  }

  return (
    <div className="mt-3 space-y-2">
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
            <button
              type="button"
              onClick={() => void resolve(String(c.value))}
              className="mt-1 text-xs text-brand-600"
            >
              Manter este
            </button>
          </li>
        ))}
      </ul>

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
          className="h-9 min-w-0 flex-1 rounded-lg border border-border px-2 text-sm text-text"
        />
        <button
          type="submit"
          className="whitespace-nowrap rounded-lg border border-border px-3 text-sm text-text"
        >
          Escrever outro valor
        </button>
      </form>
    </div>
  );
}
