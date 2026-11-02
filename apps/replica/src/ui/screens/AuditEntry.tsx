import {
  actorNames,
  deviceNames,
  patientAudit,
  patientProfile,
  retractSession,
  sessionDetail,
} from "@multi-class-crdt/schema-oncolight";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { useProjection, useRecord } from "../../engine-context.js";
import { patientFieldLabel } from "../patient-fields.js";
import { ScreenHeader } from "../ScreenHeader.js";
import { groupSessionRecord, SessionRecordList } from "./session-record-list.js";

function formatWhen(at: number): string {
  return new Date(at).toLocaleString("pt-BR", { dateStyle: "long", timeStyle: "short" });
}

export function AuditEntry() {
  const { id = "", opId = "" } = useParams();
  const record = useRecord();
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");
  const patient = useProjection(patientProfile(id));
  const entries = useProjection(patientAudit(id));
  const names = useProjection(actorNames());
  const devices = useProjection(deviceNames());

  const entry = entries.find((e) => e.opId === opId);
  const session = useProjection(sessionDetail(entry?.sessionId ?? ""));
  if (!patient || !entry) {
    return <p className="p-6 text-text-muted">Alteração não encontrada.</p>;
  }

  const author = names.get(entry.actor) ?? entry.actor;
  const device = devices.get(entry.replica);
  const amendments = entries.filter((e) => e.amends === entry.opId);
  const inSession =
    entry.sessionId === undefined
      ? []
      : entries.filter((e) => e.sessionId === entry.sessionId && e.amends === undefined);

  return (
    <div>
      <ScreenHeader title="Alteração" subtitle={patient.name} />

      <div className="space-y-3 p-4">
        <section className="rounded-2xl border border-border-subtle bg-surface p-4">
          <p className="text-sm text-text-muted">{formatWhen(entry.at)}</p>
          <p
            className={`mt-1 text-base ${entry.retracted ? "text-text-muted line-through" : "text-text"}`}
          >
            {entry.field !== undefined ? patientFieldLabel(entry.field) : entry.summary}
          </p>
          {entry.retracted && (
            <p className="mt-2 text-sm text-text-muted">
              Esta alteração foi retratada. O registro original continua no histórico.
            </p>
          )}
        </section>

        {entry.sessionId !== undefined && (
          <section className="rounded-2xl border border-border-subtle bg-surface p-4">
            <h2 className="text-sm text-text-muted">O que foi registrado nesta sessão</h2>
            <div className="mt-3">
              {session ? (
                <SessionRecordList
                  groups={groupSessionRecord(session)}
                  retracted={new Set(inSession.filter((e) => e.retracted).map((e) => e.opId))}
                />
              ) : (
                <p className="text-sm text-text-muted">
                  Esta sessão foi removida do registro deste aparelho.
                </p>
              )}
            </div>
            <Link
              to={`/patients/${id}/sessions/${entry.sessionId}`}
              className="mt-3 block font-medium text-brand-700 text-sm"
            >
              Abrir a sessão
            </Link>
          </section>
        )}

        {session && inSession.some((e) => !e.retracted) && (
          <section className="rounded-2xl border border-danger-border bg-danger-soft p-4">
            <h2 className="font-medium text-sm text-text">Remover esta sessão do prontuário</h2>
            <p className="pt-1 text-sm text-text-muted leading-6">
              A sessão sai da lista do paciente. Ela continua no histórico, marcada como removida e
              com o motivo.
            </p>

            {confirming ? (
              <div className="mt-3">
                <label htmlFor="motivo" className="block text-sm text-text-muted">
                  Motivo da remoção
                </label>
                <textarea
                  id="motivo"
                  value={reason}
                  onChange={(ev) => setReason(ev.target.value)}
                  className="mt-1 h-20 w-full rounded-xl border border-border p-2 text-sm"
                />
                <button
                  type="button"
                  disabled={reason.trim() === ""}
                  onClick={() => void record.commit(retractSession(session, reason))}
                  className="mt-2 h-11 w-full rounded-xl bg-danger font-medium text-sm text-white disabled:opacity-50"
                >
                  Confirmar remoção
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirming(true)}
                className="mt-3 h-11 w-full rounded-xl border border-border text-sm"
              >
                Remover esta sessão
              </button>
            )}
          </section>
        )}

        {entry.replaced !== undefined && (
          <section className="rounded-2xl border border-border-subtle bg-surface p-4">
            <h2 className="text-sm text-text-muted">O que foi corrigido</h2>
            <ul className="mt-2 space-y-1">
              {entry.replaced.map((field) => (
                <li key={field} className="text-sm text-text">
                  {patientFieldLabel(field)}
                </li>
              ))}
            </ul>
          </section>
        )}

        {entry.field !== undefined && (
          <section className="rounded-2xl border border-border-subtle bg-surface p-4">
            <h2 className="text-sm text-text-muted">O que mudou</h2>
            <dl className="mt-3 space-y-3">
              <div>
                <dt className="text-text-muted text-xs">Antes</dt>
                <dd className="text-sm text-text-muted">
                  {entry.previousValue !== undefined && entry.previousValue !== ""
                    ? entry.previousValue
                    : "Em branco"}
                </dd>
              </div>
              <div>
                <dt className="text-text-muted text-xs">Depois</dt>
                <dd className="font-medium text-sm text-text">
                  {entry.value !== undefined && entry.value !== "" ? entry.value : "Em branco"}
                </dd>
              </div>
            </dl>
          </section>
        )}

        <section className="rounded-2xl border border-border-subtle bg-surface p-4">
          <h2 className="text-sm text-text-muted">Quem registrou</h2>
          <dl className="mt-3 space-y-3 text-sm">
            <div>
              <dt className="text-text-muted text-xs">Pessoa</dt>
              <dd className="text-text">{author}</dd>
            </div>
            <div>
              <dt className="text-text-muted text-xs">Aparelho</dt>
              <dd className="text-text">{device ?? "Aparelho sem nome"}</dd>
              <dd className="break-all pt-0.5 text-text-faint text-xs">{entry.replica}</dd>
            </div>
            <div>
              <dt className="text-text-muted text-xs">Identificador da operação</dt>
              <dd className="break-all text-text-faint text-xs">{entry.opId}</dd>
            </div>
          </dl>
        </section>

        {amendments.length > 0 && (
          <section className="rounded-2xl border border-border-subtle bg-surface p-4">
            <h2 className="text-sm text-text-muted">Correções sobre esta alteração</h2>
            <ul className="mt-2 space-y-2">
              {amendments.map((a) => (
                <li key={a.opId} className="text-sm text-text">
                  {a.summary}
                  <span className="block text-text-muted text-xs">{formatWhen(a.at)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
