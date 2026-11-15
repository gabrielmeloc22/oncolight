import { patientProfile, sessionDetail, sessionList } from "@multi-class-crdt/schema-oncolight";
import { Printer } from "lucide-react";
import { useEffect } from "react";
import { useParams } from "react-router";
import { useProjection } from "../../engine-context.js";
import { PATIENT_FORM_FIELDS, PATIENT_FORM_SECTIONS } from "../patient-fields.js";
import { ScreenHeader } from "../ScreenHeader.js";
import {
  groupSessionRecord,
  type RecordedGroup,
  type RecordedItem,
} from "./session-record-list.js";

const sectionHeading =
  "font-semibold text-[11px] text-text-faint uppercase tracking-wider border-b border-border-subtle pb-1";

/**
 * iOS-only: true inside a Home Screen app, where WebKit ignores print() outright.
 * Chrome's installed app prints normally, so this stays narrow rather than keying
 * off display-mode.
 */
function isIosHomeScreenApp(): boolean {
  return (navigator as { standalone?: boolean }).standalone === true;
}

/** The export heads each session with its date, so its header group need not repeat it. */
function fieldsOf(
  group: RecordedGroup,
  item: RecordedItem,
): readonly (readonly [string, string])[] {
  return group.heading === "Sessão"
    ? item.fields.filter(([label]) => label !== "Data")
    : item.fields;
}

function brDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return y && m && d ? `${d}/${m}/${y}` : iso;
}

export function PatientRecord() {
  const { id = "" } = useParams();
  const patient = useProjection(patientProfile(id));
  const sessions = useProjection(sessionList(id));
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

  // An iOS Home Screen app ignores print() outright, and it cannot be handed to
  // the browser either: the unlocked vault lives in memory, so any navigation that
  // reloads the app drops it and lands on the login screen. Until the PDF is built
  // in the app, that case says so instead of appearing to do something.
  const noPrinting = isIosHomeScreenApp();
  function exportNow() {
    window.print();
  }

  if (!patient) return <p className="p-6 text-text-muted">Paciente não encontrado.</p>;

  // Oldest first: a record reads forward, where the profile lists the recent ones.
  const ordered = [...sessions].sort((a, b) => a.date.localeCompare(b.date));
  const recordNumber = String(patient.recordNumber ?? "");

  return (
    <div>
      <div className="print:hidden">
        <ScreenHeader title="Prontuário" subtitle={patient.name} />
        <div className="px-5 pt-4">
          {noPrinting ? (
            <p className="rounded-[14px] border border-border bg-surface-muted p-3 text-sm text-text-muted leading-5">
              Neste aparelho ainda não é possível gerar o PDF pelo aplicativo instalado. O
              prontuário completo está logo abaixo e pode ser lido aqui.
            </p>
          ) : (
            <button
              type="button"
              onClick={exportNow}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-[14px] bg-brand-500 font-medium text-sm text-white"
            >
              <Printer className="h-4 w-4" aria-hidden />
              Baixar PDF
            </button>
          )}
        </div>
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
                {fieldsOf(group, item).map(([label, value]) => (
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
