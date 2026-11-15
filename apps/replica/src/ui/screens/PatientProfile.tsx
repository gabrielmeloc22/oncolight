import {
  ageAt,
  changeStatus,
  deathRetraction,
  patientIdentities,
  patientProfile,
  patientScopeOpIds,
  recordErasure,
  retractDeath,
  sessionList,
  updatePatient,
} from "@multi-class-crdt/schema-oncolight";
import { ChevronDown, FileDown, History, Plus, Zap } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router";
import { useProjection, useRecord } from "../../engine-context.js";
import { useSyncState } from "../../sync-context.js";
import { BackLink } from "../BackLink.js";
import { PatientField } from "../PatientField.js";
import { PATIENT_FORM_FIELDS, PATIENT_FORM_SECTIONS } from "../patient-fields.js";

/** dd/mm from an ISO date, without dragging a locale into the render. */
function shortDate(iso: string): string {
  const [, m, d] = iso.split("-");
  return m && d ? `${d}/${m}` : iso;
}

/** One label per status `patientProfile` can project, including `unresolved` — an operation this replica can't read. */
const STATUS_LABELS: Record<string, string> = {
  in_treatment: "Em tratamento",
  completed: "Tratamento finalizado",
  deceased: "Óbito registrado",
  unresolved: "Situação não reconhecida",
};

/**
 * States exactly what erasure reaches and what it does not. Every clause here is
 * a claim the system can keep: nothing about a device that keeps a copy and lies.
 */
const ERASURE_NOTICE =
  "Apagar não é corrigir. O registro deixa de ser enviado, e nenhum aparelho novo vai recebê-lo. " +
  "Os aparelhos que já têm esse registro apagam a parte deles na próxima vez que se " +
  "conectarem — um aparelho que nunca mais se conectar continua com o que já tinha. " +
  "As fotos tiradas neste aparelho ficam guardadas nele e não são apagadas por aqui. " +
  "Fica registrado quem apagou, quando e por quê.";

const ABSORBED_NOTICE =
  "O cadastro que você abriu foi unificado com este, porque alguém confirmou que são a mesma " +
  "criança. Nada foi apagado: as sessões continuam no cadastro em que foram registradas.";

/** Enough to read the recent course of treatment without burying the rest of the record. */
const SESSIONS_SHOWN = 5;

export function PatientProfile() {
  const { id = "" } = useParams();
  const { state } = useLocation();
  const record = useRecord();
  const patient = useProjection(patientProfile(id));
  const recordedSessions = useProjection(sessionList(id));
  const death = useProjection(deathRetraction(id));
  const survivor = useProjection(patientIdentities).get(id);
  const [confirmingDeath, setConfirmingDeath] = useState(false);
  const [confirmingRetraction, setConfirmingRetraction] = useState(false);
  const [retractionReason, setRetractionReason] = useState("");
  const [confirmingErasure, setConfirmingErasure] = useState(false);
  const [erasureReason, setErasureReason] = useState("");
  const [erasureError, setErasureError] = useState<string | null>(null);
  const [erasing, setErasing] = useState(false);
  const [allSessions, setAllSessions] = useState(false);
  const sync = useSyncState();
  // Read before the erasure, since afterwards there is nothing in this scope to read.
  const scopeOpIds = useProjection(patientScopeOpIds(id));
  const navigate = useNavigate();
  const today = useMemo(() => new Date(), []);

  async function erasePatient() {
    if (sync.status !== "ready") return;
    setErasing(true);
    setErasureError(null);
    // Recorded first and in the workspace scope, so the trace is committed
    // before the operations it accounts for are gone. Erasure is not correction.
    await record.commit(recordErasure(id, erasureReason));
    const outcome = await sync.erase(scopeOpIds);
    setErasing(false);
    if (!outcome.ok) {
      setErasureError(outcome.error);
      return;
    }
    navigate("/patients", { replace: true });
  }

  // The absorbed record is never shown on its own: every link to it, saved or typed,
  // lands on the record that stands. Its own operations are untouched in the log.
  if (survivor !== undefined) {
    return <Navigate to={`/patients/${survivor}`} replace state={{ absorbedFrom: id }} />;
  }

  if (!patient) return <p className="p-6 text-text-muted">Paciente não encontrado.</p>;

  const absorbedFrom = (state as { readonly absorbedFrom?: string } | null)?.absorbedFrom;

  const age = ageAt(patient.birthDate, today);
  const terminal = patient.status === "deceased";
  // Display ordering, over the session's own clinical date — never merge ordering.
  const sessions = [...recordedSessions].sort((a, b) => b.date.localeCompare(a.date));
  const latest = sessions[0];
  const shown = allSessions ? sessions : sessions.slice(0, SESSIONS_SHOWN);

  return (
    <div>
      <header className="rounded-b-[24px] bg-gradient-to-br from-brand-500 to-brand-700 px-5 pt-14 pb-6 text-white">
        <div className="flex items-center justify-between">
          <BackLink to="/patients" label="Voltar para a lista de pacientes" onBrand />
          <p className="text-sm leading-5 opacity-90">Perfil do paciente</p>
          <Link
            to={`/patients/${id}/history`}
            aria-label="Ver histórico de alterações"
            className="flex h-10 w-10 items-center justify-center rounded-full"
          >
            <History className="h-5 w-5" aria-hidden />
          </Link>
        </div>

        <div className="flex items-center gap-3 pt-4">
          <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-white/20 font-display text-xl">
            {patient.name.trim().charAt(0).toUpperCase() || "?"}
          </span>
          <div className="min-w-0">
            <h1 className="truncate font-display font-medium text-2xl leading-9">{patient.name}</h1>
            <p className="pt-0.5 text-xs leading-4 opacity-90">
              {age !== undefined ? `${age} anos · ` : ""}
              {patient.diagnosis}
            </p>
          </div>
        </div>

        {/* Three chips, each derived from the log, never stored. */}
        <div className="grid grid-cols-3 gap-2 pt-5">
          <Chip label="Sessões" value={String(patient.sessions)} />
          <Chip
            label="Última mucosite"
            value={latest?.mucositisGrade !== undefined ? `Grau ${latest.mucositisGrade}` : "—"}
          />
          <Chip
            label="Início"
            value={patient.treatmentStart ? shortDate(String(patient.treatmentStart)) : "—"}
          />
        </div>
      </header>

      <section className="space-y-3 p-4">
        {absorbedFrom !== undefined && (
          <div className="rounded-card border border-border bg-surface-muted p-4">
            <p className="text-sm text-text-muted">{ABSORBED_NOTICE}</p>
          </div>
        )}

        <div className="rounded-2xl border border-border-subtle bg-surface p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm text-text">Sessões de laserterapia</h2>
            <Link
              to={`/patients/${id}/sessions/new`}
              className="flex h-8 items-center gap-1 rounded-full bg-brand-500 px-3 font-medium text-white text-xs leading-4"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden />
              Nova sessão
            </Link>
          </div>

          {sessions.length === 0 ? (
            <p className="pt-3 text-sm text-text-muted">Nenhuma sessão registrada.</p>
          ) : (
            <ul className="space-y-2 pt-3">
              {shown.map((session) => (
                <li key={session.id}>
                  <Link
                    to={`/patients/${id}/sessions/${session.id}`}
                    className="flex items-center gap-3 rounded-[14px] bg-surface-muted p-3"
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-brand-150">
                      <Zap className="h-4 w-4 text-brand-700" aria-hidden />
                    </span>
                    <span className="min-w-0">
                      <span className="block font-medium text-sm text-text leading-5">
                        {session.date || "Sem data"}
                      </span>
                      <span className="block truncate font-medium text-[11px] text-text-muted leading-[16.5px]">
                        {session.mucositisGrade !== undefined
                          ? `Mucosite grau ${session.mucositisGrade}`
                          : "Grau não registrado"}
                        {" · "}
                        {session.applicationCount === 1
                          ? "1 sítio"
                          : `${session.applicationCount} sítios`}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}

          {sessions.length > shown.length && (
            <button
              type="button"
              onClick={() => setAllSessions(true)}
              className="pt-3 font-medium text-brand-600 text-sm"
            >
              Ver todas as {sessions.length} sessões
            </button>
          )}
        </div>

        <Link
          to={`/patients/${id}/print`}
          className="flex h-12 items-center justify-center gap-2 rounded-card border border-border bg-surface font-medium text-sm text-text-body"
        >
          <FileDown className="h-4 w-4" aria-hidden />
          Exportar prontuário em PDF
        </Link>

        <PatientFields patientId={id} patient={patient} />

        <div className="rounded-card border border-border bg-surface p-4">
          <h2 className="mb-3 text-sm text-text-muted">Situação</h2>

          <p className="mb-3 text-sm">{STATUS_LABELS[patient.status] ?? patient.status}</p>

          {patient.statusContradiction && (
            <p className="mb-3 text-sm text-text-muted">
              Houve registros contraditórios de situação para este paciente, feitos por pessoas
              diferentes. O registro atual permanece válido; veja os detalhes no{" "}
              <Link to={`/patients/${id}/history`} className="text-brand-600">
                histórico do paciente
              </Link>
              .
            </p>
          )}

          {patient.status === "unresolved" && (
            <p className="mb-3 text-sm text-text-muted">
              Este aparelho não reconhece a situação registrada para este paciente — ela pode ter
              sido gravada por outra versão do aplicativo. Nenhuma situação é assumida no lugar
              dela.
            </p>
          )}

          {terminal ? (
            <div>
              {/* The absorbing state guarantees no later status write displaces it, on any device, but the operation can still be retracted. */}
              <p className="mb-3 text-sm text-text-muted">
                Nenhuma outra situação registrada depois altera isto, em nenhum aparelho. Corrigir
                um registro equivocado exige uma retratação, que fica visível no histórico.
              </p>

              {confirmingRetraction ? (
                <div className="rounded-xl border border-danger-border bg-danger-soft p-3">
                  <p className="mb-3 text-sm">
                    A retratação exige um motivo e fica visível no histórico, ao lado do registro
                    original. Ao confirmar, o paciente volta para "{STATUS_LABELS[death.resumesAs]}
                    ".
                  </p>
                  <label htmlFor="retraction-reason" className="mb-1 block text-sm text-text-muted">
                    Motivo da retratação
                  </label>
                  <textarea
                    id="retraction-reason"
                    value={retractionReason}
                    onChange={(e) => setRetractionReason(e.target.value)}
                    className="mb-3 h-20 w-full rounded-xl border border-border p-2 text-sm"
                  />
                  <Action
                    label="Confirmar retratação"
                    destructive
                    disabled={retractionReason.trim() === ""}
                    onClick={() => {
                      record.commit(retractDeath(id, retractionReason, death.deathOpIds));
                      setConfirmingRetraction(false);
                      setRetractionReason("");
                    }}
                  />
                </div>
              ) : (
                <Action
                  label="Retratar o registro de óbito"
                  onClick={() => setConfirmingRetraction(true)}
                />
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {patient.status === "in_treatment" && (
                <Action
                  label="Registrar alta"
                  onClick={() => record.commit(changeStatus(id, "completed"))}
                />
              )}
              {patient.status === "completed" && (
                <Action
                  label="Registrar recidiva"
                  onClick={() => record.commit(changeStatus(id, "in_treatment"))}
                />
              )}

              {confirmingDeath ? (
                <div className="rounded-xl border border-danger-border bg-danger-soft p-3">
                  <p className="mb-3 text-sm">
                    Registrar óbito <strong>prevalece</strong> sobre qualquer situação anotada
                    depois, em qualquer aparelho. Um registro equivocado só se corrige por
                    retratação, que fica visível no histórico.
                  </p>
                  <Action
                    label="Confirmar óbito"
                    destructive
                    onClick={() => record.commit(changeStatus(id, "deceased"))}
                  />
                </div>
              ) : (
                <Action label="Registrar óbito" onClick={() => setConfirmingDeath(true)} />
              )}
            </div>
          )}
        </div>

        <div className="rounded-card border border-border bg-surface p-4">
          <h2 className="mb-3 text-sm text-text-muted">Apagar o cadastro</h2>
          {confirmingErasure ? (
            <div className="rounded-xl border border-danger-border bg-danger-soft p-3">
              <p className="mb-3 text-sm">{ERASURE_NOTICE}</p>
              <label htmlFor="erasure-reason" className="mb-1 block text-sm text-text-muted">
                Motivo do apagamento
              </label>
              <textarea
                id="erasure-reason"
                value={erasureReason}
                onChange={(e) => setErasureReason(e.target.value)}
                className="mb-3 h-20 w-full rounded-xl border border-border p-2 text-sm"
              />
              {erasureError && (
                <p role="alert" className="mb-3 text-sm text-danger">
                  {erasureError}
                </p>
              )}
              <Action
                label={erasing ? "Apagando..." : "Confirmar apagamento"}
                destructive
                disabled={erasing || erasureReason.trim() === ""}
                onClick={erasePatient}
              />
            </div>
          ) : (
            <Action label="Apagar este cadastro" onClick={() => setConfirmingErasure(true)} />
          )}
        </div>
      </section>
    </div>
  );
}

function Action({
  label,
  onClick,
  disabled = false,
  destructive = false,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  destructive?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`h-11 w-full rounded-xl text-sm disabled:opacity-50 ${
        destructive ? "bg-danger font-medium text-white" : "border border-border"
      }`}
    >
      {label}
    </button>
  );
}

function Chip({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[14px] bg-white/15 p-2.5 text-center">
      <p className="text-[10px] leading-[15px] opacity-80">{label}</p>
      <p className="pt-0.5 text-sm leading-5">{value}</p>
    </div>
  );
}

/**
 * The record's own fields, grouped the way the form groups them. Editing commits
 * on Salvar and nowhere else: a clinical record should never gain an operation
 * per keystroke.
 */
function PatientFields({
  patientId,
  patient,
}: {
  patientId: string;
  patient: Record<string, unknown>;
}) {
  const record = useRecord();
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const current = (field: string) => edits[field] ?? String(patient[field] ?? "");
  const changed = Object.entries(edits).filter(
    ([field, value]) => value.trim() !== String(patient[field] ?? ""),
  );

  async function save() {
    setSaving(true);
    await record.commit(updatePatient(patientId, Object.fromEntries(changed)));
    setEdits({});
    setSaving(false);
  }

  return (
    <div className="rounded-2xl border border-border-subtle bg-surface px-4">
      {PATIENT_FORM_SECTIONS.map((section) => (
        <details key={section} className="border-border-subtle border-b last:border-b-0">
          <summary className="flex cursor-pointer items-center justify-between py-4 font-display font-medium text-sm text-text leading-5">
            {section}
            <ChevronDown className="h-4 w-4 shrink-0 text-text-muted" aria-hidden />
          </summary>

          <div className="space-y-4 pb-4">
            {PATIENT_FORM_FIELDS.filter((f) => f.section === section).map((def) => (
              <PatientField
                key={def.field}
                def={def}
                value={current(def.field)}
                onChange={(value) => setEdits((v) => ({ ...v, [def.field]: value }))}
              />
            ))}
          </div>
        </details>
      ))}

      {changed.length > 0 && (
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving}
          className="my-4 h-11 w-full rounded-xl bg-brand-500 font-medium text-sm text-white disabled:opacity-60"
        >
          {saving ? "Salvando..." : "Salvar alterações"}
        </button>
      )}
    </div>
  );
}
