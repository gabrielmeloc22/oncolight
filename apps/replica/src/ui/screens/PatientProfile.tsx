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
} from "@multi-class-crdt/schema-oncolight";
import { Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router";
import { useProjection, useRecord } from "../../engine-context.js";
import { useSyncState } from "../../sync-context.js";
import { BackLink } from "../BackLink.js";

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

const DISPLAYED_FIELDS = [
  { field: "recordNumber", label: "Prontuário" },
  { field: "region", label: "Região" },
  { field: "city", label: "Município" },
  { field: "treatment", label: "Tratamento" },
  { field: "companion", label: "Acompanhante" },
  { field: "contact", label: "Contato" },
] as const;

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

  return (
    <div>
      <header className="rounded-b-3xl bg-gradient-to-br from-brand-400 via-brand-500 to-brand-700 p-5 pt-14 text-white">
        <BackLink to="/patients" label="Voltar para a lista de pacientes" onBrand />
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-white/20 font-display text-xl">
            {patient.name.trim().charAt(0).toUpperCase() || "?"}
          </span>
          <div className="min-w-0">
            <h1 className="truncate font-display text-2xl">{patient.name}</h1>
            <p className="text-sm opacity-90">
              {age !== undefined ? `${age} anos · ` : ""}
              {patient.diagnosis}
            </p>
          </div>
        </div>

        {/* Three chips, each derived from the log, never stored. */}
        <div className="mt-4 grid grid-cols-3 gap-2">
          <div className="rounded-card bg-white/15 p-3">
            <p className="text-xs opacity-90">Sessões</p>
            <p className="text-xl">{patient.sessions}</p>
          </div>
          <div className="rounded-card bg-white/15 p-3">
            <p className="text-xs opacity-90">Mucosite</p>
            <p className="text-xl">
              {latest?.mucositisGrade !== undefined ? `Grau ${latest.mucositisGrade}` : "—"}
            </p>
          </div>
          <div className="rounded-card bg-white/15 p-3">
            <p className="text-xs opacity-90">Última sessão</p>
            <p className="text-xl">{latest ? shortDate(latest.date) : "—"}</p>
          </div>
        </div>
        <Link
          to={`/patients/${id}/sessions/new`}
          className="mt-3 inline-flex items-center gap-1 rounded-full bg-white/20 px-3 py-1.5 text-xs text-white"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          Nova sessão
        </Link>
      </header>

      <section className="space-y-3 p-4">
        {absorbedFrom !== undefined && (
          <div className="rounded-card border border-border bg-surface-muted p-4">
            <p className="text-sm text-text-muted">{ABSORBED_NOTICE}</p>
          </div>
        )}

        <div className="rounded-card border border-border bg-surface p-4">
          <h2 className="mb-3 text-sm text-text-muted">Identificação</h2>
          <dl className="space-y-2">
            {DISPLAYED_FIELDS.map(({ field, label }) => (
              <div key={field} className="flex justify-between gap-4 text-sm">
                <dt className="text-text-muted">{label}</dt>
                <dd className="text-right">{String(patient[field] ?? "-")}</dd>
              </div>
            ))}
          </dl>
          <Link to={`/patients/${id}/edit`} className="mt-4 block text-sm text-brand-600">
            Editar dados
          </Link>
        </div>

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
          <h2 className="mb-3 text-sm text-text-muted">Sessões registradas</h2>
          {sessions.length === 0 ? (
            <p className="text-sm text-text-muted">Nenhuma sessão registrada.</p>
          ) : (
            <ul className="space-y-2">
              {sessions.map((session) => (
                <li key={session.id}>
                  {/* The only way into the correction screen — everything on this row is derived, nothing stored. */}
                  <Link
                    to={`/patients/${id}/sessions/${session.id}`}
                    className="flex justify-between gap-4 text-sm text-text"
                  >
                    <span>{session.date || "Sem data"}</span>
                    <span className="text-right text-text-muted">
                      {session.mucositisGrade !== undefined
                        ? `Grau ${session.mucositisGrade}`
                        : "Grau não registrado"}
                      {" - "}
                      {session.applicationCount === 1
                        ? "1 sítio"
                        : `${session.applicationCount} sítios`}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>

        <Link to={`/patients/${id}/history`} className="block text-center text-sm text-brand-600">
          Ver histórico de alterações
        </Link>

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
