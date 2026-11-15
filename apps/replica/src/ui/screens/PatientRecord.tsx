import { patientProfile, sessionDetail, sessionList } from "@multi-class-crdt/schema-oncolight";
import { Printer } from "lucide-react";
import { useEffect, useRef } from "react";
import { useParams } from "react-router";
import { useProjection } from "../../engine-context.js";
import { PATIENT_FORM_FIELDS, PATIENT_FORM_SECTIONS } from "../patient-fields.js";
import { ScreenHeader } from "../ScreenHeader.js";
import { groupSessionRecord } from "./session-record-list.js";

const sectionHeading =
  "font-semibold text-[11px] text-text-faint uppercase tracking-wider border-b border-border-subtle pb-1";

function brDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return y && m && d ? `${d}/${m}/${y}` : iso;
}

export function PatientRecord() {
  const { id = "" } = useParams();
  const patient = useProjection(patientProfile(id));
  const sessions = useProjection(sessionList(id));
  const printed = useRef(false);
  const name = patient?.name;

  // The browser names the saved file after the document title.
  useEffect(() => {
    if (name === undefined) return;
    const previous = document.title;
    document.title = `Prontuário - ${name}`;
    return () => {
      document.title = previous;
    };
  }, [name]);

  // Opening this screen is the export; the header button is for a second try.
  useEffect(() => {
    if (name === undefined || printed.current || typeof window.print !== "function") return;
    printed.current = true;
    window.print();
  }, [name]);

  if (!patient) return <p className="p-6 text-text-muted">Paciente não encontrado.</p>;

  // Oldest first: a record reads forward, where the profile lists the recent ones.
  const ordered = [...sessions].sort((a, b) => a.date.localeCompare(b.date));
  const recordNumber = String(patient.recordNumber ?? "");

  return (
    <div>
      <div className="print:hidden">
        <ScreenHeader
          title="Prontuário"
          subtitle={patient.name}
          actions={
            <button
              type="button"
              aria-label="Baixar em PDF"
              onClick={() => window.print()}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
            >
              <Printer className="h-5 w-5 text-brand-700" aria-hidden />
            </button>
          }
        />
      </div>

      <div className="space-y-6 px-5 py-6 text-text">
        <header className="break-inside-avoid border-border-subtle border-b pb-4">
          <h2 className="font-display font-medium text-xl leading-7">Prontuário de laserterapia</h2>
          <p className="pt-1 text-sm text-text-body">
            {patient.name}
            {recordNumber !== "" && ` · Prontuário ${recordNumber}`}
          </p>
          <p className="text-sm text-text-muted">
            Emitido em {new Date().toLocaleDateString("pt-BR")}
          </p>
        </header>

        {PATIENT_FORM_SECTIONS.map((section) => {
          // A blank field is an observation nobody made, so it is left out rather
          // than printed as an empty line.
          const filled = PATIENT_FORM_FIELDS.filter(
            (f) => f.section === section && String(patient[f.field] ?? "").trim() !== "",
          );
          if (filled.length === 0) return null;
          return (
            <section key={section} className="break-inside-avoid">
              <h3 className={sectionHeading}>{section}</h3>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 pt-3">
                {filled.map((f) => (
                  <div key={f.field}>
                    <dt className="text-text-muted text-xs">{f.label}</dt>
                    <dd className="pt-0.5 text-sm leading-5">
                      {f.type === "date"
                        ? brDate(String(patient[f.field]))
                        : String(patient[f.field])}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          );
        })}

        <section>
          <h3 className={sectionHeading}>Sessões de laserterapia ({ordered.length})</h3>
          {ordered.length === 0 ? (
            <p className="pt-3 text-sm text-text-muted">Nenhuma sessão registrada.</p>
          ) : (
            ordered.map((session) => <PrintedSession key={session.id} session={session} />)
          )}
        </section>

        <p className="border-border-subtle border-t pt-4 text-text-muted text-xs leading-5">
          Documento com dados clínicos identificáveis. Guarde e compartilhe conforme as regras da
          instituição.
        </p>
      </div>
    </div>
  );
}

function PrintedSession({ session }: { session: { readonly id: string; readonly date: string } }) {
  const detail = useProjection(sessionDetail(session.id));
  if (!detail) return null;

  return (
    <article className="break-inside-avoid pt-5">
      <h4 className="font-medium text-sm">Sessão de {brDate(session.date)}</h4>
      {groupSessionRecord(detail).map((group) => (
        <div key={group.heading} className="pt-3">
          <p className="text-text-muted text-xs">{group.heading}</p>
          {group.items.map((item) => (
            <div key={item.opId} className="pt-1.5">
              {/* A single-item group already carries the name in its heading. */}
              {(group.items.length > 1 || item.title !== group.heading) && (
                <p className="text-sm">{item.title}</p>
              )}
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 pt-1">
                {item.fields.map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-text-muted text-xs">{label}</dt>
                    <dd className="pt-0.5 text-sm leading-5">{value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
      ))}
    </article>
  );
}
