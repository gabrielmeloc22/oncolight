import type { PatientProfile, SessionDetail } from "@multi-class-crdt/schema-oncolight";
import { PATIENT_FORM_FIELDS, PATIENT_FORM_SECTIONS } from "../patient-fields.js";
import { sessionFieldLabel } from "./session/session-fields.js";
import {
  groupSessionRecord,
  type RecordedGroup,
  type RecordedItem,
} from "./session-record-list.js";

export type RecordField = readonly [label: string, value: string];

/**
 * One block of a patient's record: a heading, the fields recorded under it, and
 * the blocks nested below. The document is this shape all the way down, so the
 * screen and the PDF carry the same content without either one restating it.
 */
export type RecordBlock = {
  readonly heading?: string;
  readonly fields: readonly RecordField[];
  readonly blocks: readonly RecordBlock[];
  /** Says in words that nothing was recorded under this heading. */
  readonly note?: string;
};

export type PatientRecordDocument = {
  readonly title: string;
  readonly subtitle: string;
  readonly issuedOn: string;
  readonly blocks: readonly RecordBlock[];
  readonly notice: string;
  /** Carries the accents: the share sheet and the download both keep them. */
  readonly fileName: string;
};

export type RecordedSession = { readonly date: string; readonly detail: SessionDetail };

const TITLE = "Prontuário de laserterapia";

const NOTICE =
  "Documento com dados clínicos identificáveis. Guarde e compartilhe conforme as regras da " +
  "instituição.";

const NO_SESSIONS = "Nenhuma sessão registrada.";

function brDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return y && m && d ? `${d}/${m}/${y}` : iso;
}

/** Not toLocaleDateString: the document reads the same wherever it is generated. */
function brDateOf(at: Date): string {
  const d = String(at.getDate()).padStart(2, "0");
  const m = String(at.getMonth() + 1).padStart(2, "0");
  return `${d}/${m}/${at.getFullYear()}`;
}

/** A heading with nothing under it is noise on a page someone has to read. */
function filled(block: RecordBlock): boolean {
  return block.fields.length > 0 || block.blocks.length > 0 || block.note !== undefined;
}

function profileBlocks(patient: PatientProfile): readonly RecordBlock[] {
  return PATIENT_FORM_SECTIONS.flatMap((section) => {
    // A blank field is an observation nobody made, so it is left out rather than
    // printed as an empty line.
    const recorded = PATIENT_FORM_FIELDS.filter(
      (f) => f.section === section && String(patient[f.field] ?? "").trim() !== "",
    );
    if (recorded.length === 0) return [];
    return [
      {
        heading: section,
        fields: recorded.map(
          (f): RecordField => [
            f.label,
            f.type === "date" ? brDate(String(patient[f.field])) : String(patient[f.field]),
          ],
        ),
        blocks: [],
      },
    ];
  });
}

/** The session's own heading carries its date, so the header group need not repeat it. */
function fieldsOf(group: RecordedGroup, item: RecordedItem): readonly RecordField[] {
  return group.heading === "Sessão"
    ? item.fields.filter(([label]) => label !== sessionFieldLabel("date"))
    : item.fields;
}

function groupBlock(group: RecordedGroup): RecordBlock {
  const only = group.items.length === 1 ? group.items[0] : undefined;
  // A group holding one item already names it in the heading.
  if (only && only.title === group.heading) {
    return { heading: group.heading, fields: fieldsOf(group, only), blocks: [] };
  }
  return {
    heading: group.heading,
    fields: [],
    blocks: group.items
      .map(
        (item): RecordBlock => ({ heading: item.title, fields: fieldsOf(group, item), blocks: [] }),
      )
      .filter(filled),
  };
}

function sessionBlock(session: RecordedSession): RecordBlock {
  return {
    heading: `Sessão de ${brDate(session.date)}`,
    fields: [],
    blocks: groupSessionRecord(session.detail).map(groupBlock).filter(filled),
  };
}

function fileNameFor(patient: PatientProfile): string {
  const recordNumber = String(patient.recordNumber ?? "").trim();
  const parts = [TITLE.split(" ")[0], patient.name.trim(), recordNumber].filter((p) => p !== "");
  // A slash or a colon would split the name into directories on some platforms.
  return `${parts.join(" - ").replace(/[\\/:*?"<>|]/g, "-")}.pdf`;
}

export function patientRecordDocument(
  patient: PatientProfile,
  sessions: readonly RecordedSession[],
  issuedAt: Date,
): PatientRecordDocument {
  // Oldest first: a record reads forward, where the profile lists the recent ones.
  const ordered = [...sessions].sort((a, b) => a.date.localeCompare(b.date));
  const recordNumber = String(patient.recordNumber ?? "").trim();

  return {
    title: TITLE,
    subtitle: recordNumber === "" ? patient.name : `${patient.name} · Prontuário ${recordNumber}`,
    issuedOn: `Emitido em ${brDateOf(issuedAt)}`,
    blocks: [
      ...profileBlocks(patient),
      {
        heading: `Sessões de laserterapia (${ordered.length})`,
        fields: [],
        blocks: ordered.map(sessionBlock),
        ...(ordered.length === 0 ? { note: NO_SESSIONS } : {}),
      },
    ],
    notice: NOTICE,
    fileName: fileNameFor(patient),
  };
}
