import { patientProfile, sessionDetail, sessionList } from "@multi-class-crdt/schema-oncolight";
import { Download, Share2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router";
import { useProjection, useRecord } from "../../engine-context.js";
import { ScreenHeader } from "../ScreenHeader.js";
import { patientRecordDocument, type RecordBlock } from "./patient-record-document.js";

type Renderer = typeof import("./patient-record-pdf.js");

const FAILED = "Não deu para gerar o PDF agora. Tente de novo.";

const HEADING_CLASS: readonly string[] = [
  "font-semibold text-[11px] text-text-faint uppercase tracking-wider border-b border-border-subtle pb-1",
  "font-medium text-sm",
  "text-text-muted text-xs",
  "text-sm",
];

/** A file can only be handed over through the share sheet, and not every device has one. */
function canShareFile(): boolean {
  const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
  if (nav.canShare === undefined) return false;
  return nav.canShare({ files: [new File([], "x.pdf", { type: "application/pdf" })] });
}

/** Dismissing the share sheet is a decision, not a failure to fall back from. */
function dismissed(reason: unknown): boolean {
  return reason instanceof Error && reason.name === "AbortError";
}

function saveFile(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  // Released on the next turn: revoking during the click cancels the download.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function PatientRecord() {
  const { id = "" } = useParams();
  const record = useRecord();
  const patient = useProjection(patientProfile(id));
  const sessions = useProjection(sessionList(id));
  const [renderer, setRenderer] = useState<Renderer>();
  const [error, setError] = useState<string>();
  const sharing = useRef(canShareFile());
  const name = patient?.name;

  // The browser names a downloaded page after the document title.
  useEffect(() => {
    if (name === undefined) return;
    const previous = document.title;
    document.title = `Prontuário - ${name}`;
    return () => {
      document.title = previous;
    };
  }, [name]);

  // Loaded on arrival rather than on the tap: Safari drops the user gesture
  // across an await, and the share sheet only opens inside one.
  useEffect(() => {
    let alive = true;
    void import("./patient-record-pdf.js").then((module) => {
      if (alive) setRenderer(module);
    });
    return () => {
      alive = false;
    };
  }, []);

  const full = useMemo(() => {
    if (!patient) return undefined;
    // Read once, not subscribed per session: this screen is the record as it
    // stands when it is opened, and the export has to be a single moment.
    const recorded = sessions.flatMap((session) => {
      const detail = record.select(sessionDetail(session.id)).get();
      return detail === undefined ? [] : [{ date: session.date, detail }];
    });
    return patientRecordDocument(patient, recorded, new Date());
  }, [patient, sessions, record]);

  function exportNow() {
    if (renderer === undefined || full === undefined) return;
    setError(undefined);
    try {
      const blob = renderer.patientRecordPdf(full).output("blob");
      const file = new File([blob], full.fileName, { type: "application/pdf" });
      if (!sharing.current) {
        saveFile(blob, full.fileName);
        return;
      }
      // Reached with nothing awaited since the tap, or iOS refuses the sheet.
      void navigator.share({ files: [file], title: full.subtitle }).catch((reason: unknown) => {
        if (!dismissed(reason)) saveFile(blob, full.fileName);
      });
    } catch {
      setError(FAILED);
    }
  }

  if (!patient || !full) return <p className="p-6 text-text-muted">Paciente não encontrado.</p>;

  return (
    <div>
      <div className="print:hidden">
        <ScreenHeader title="Prontuário" subtitle={patient.name} />
        <div className="px-5 pt-4">
          <button
            type="button"
            onClick={exportNow}
            disabled={renderer === undefined}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-[14px] bg-brand-500 font-medium text-sm text-white disabled:opacity-60"
          >
            {sharing.current ? (
              <Share2 className="h-4 w-4" aria-hidden />
            ) : (
              <Download className="h-4 w-4" aria-hidden />
            )}
            {renderer === undefined
              ? "Preparando PDF..."
              : sharing.current
                ? "Compartilhar PDF"
                : "Baixar PDF"}
          </button>
          {error !== undefined && (
            <p role="alert" className="pt-2 text-danger text-sm">
              {error}
            </p>
          )}
        </div>
      </div>

      <div className="space-y-6 px-5 py-6 text-text">
        <header className="break-inside-avoid border-border-subtle border-b pb-4">
          <h2 className="font-display font-medium text-xl leading-7">{full.title}</h2>
          <p className="pt-1 text-sm text-text-body">{full.subtitle}</p>
          <p className="text-sm text-text-muted">{full.issuedOn}</p>
        </header>

        {full.blocks.map((block, index) => (
          <Block key={block.heading ?? index} block={block} depth={0} />
        ))}

        <p className="border-border-subtle border-t pt-4 text-text-muted text-xs leading-5">
          {full.notice}
        </p>
      </div>
    </div>
  );
}

function Block({ block, depth }: { readonly block: RecordBlock; readonly depth: number }) {
  const heading = HEADING_CLASS[Math.min(depth, HEADING_CLASS.length - 1)];

  return (
    <section className={depth === 0 ? "break-inside-avoid" : "break-inside-avoid pt-3"}>
      {block.heading !== undefined && <h3 className={heading}>{block.heading}</h3>}
      {block.note !== undefined && <p className="pt-3 text-sm text-text-muted">{block.note}</p>}
      {block.fields.length > 0 && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 pt-3">
          {block.fields.map(([label, value]) => (
            <div key={label}>
              <dt className="text-text-muted text-xs">{label}</dt>
              <dd className="pt-0.5 text-sm leading-5">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {/* Two applications can share a site, so the heading alone is not a key. */}
      {block.blocks.map((nested, index) => (
        <Block key={`${nested.heading ?? ""}-${index}`} block={nested} depth={depth + 1} />
      ))}
    </section>
  );
}
