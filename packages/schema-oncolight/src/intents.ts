import {
  amend,
  attribute,
  decideIdentity,
  event,
  newOpId,
  type OpDraft,
  type OpId,
  WORKSPACE,
} from "@multi-class-crdt/engine";
import {
  type ApplicationPayload,
  type AssessmentPayload,
  type ChimesPayload,
  type ExamPayload,
  type GeneralSignKey,
  type GeneralSignsPayload,
  type LesionsPayload,
  type OagPayload,
  type PhotoPayload,
  type SessionPayload,
  UNANSWERED,
} from "./entities.js";
import {
  CHIMES_QUESTIONS,
  GENERAL_SIGNS,
  HEMATOLOGY_ANALYTES,
  LASER_SITES,
  OAG_CATEGORIES,
} from "./instruments.js";
import type { Recorded, SessionDetail } from "./projections.js";
import { PATIENT_FIELDS, type Status } from "./schema.js";

export type PatientFields = Record<string, string>;

const ref = (id: string) => ({ kind: "patient", id });

// No creation operation: a patient exists once an `attribute` references them.
export function createPatient(id: string, fields: PatientFields): OpDraft[] {
  return updatePatient(id, fields);
}

export function updatePatient(id: string, fields: PatientFields): OpDraft[] {
  return Object.entries(fields)
    .filter(([field]) => PATIENT_FIELDS.includes(field))
    .map(([field, value]) => attribute(ref(id), id, field, value));
}

export function changeStatus(id: string, status: Status): OpDraft[] {
  return [attribute(ref(id), id, "status", status)];
}

// Ids come from the caller (a projection): a draft is a pure function over its
// arguments and cannot read the log to find the standing death operations itself.
// One retraction per id — the absorbing flag is set by any one of them, so
// withdrawing only the displayed operation would leave the patient still deceased.
export function retractDeath(id: string, reason: string, deathOpIds: readonly OpId[]): OpDraft[] {
  const trimmed = reason.trim();
  if (trimmed === "") return [];
  return deathOpIds.map((opId) => amend(ref(id), id, opId, { retracts: { reason: trimmed } }));
}

// Scoped to the patient, not a reserved scope, so it lands in the same index
// bucket as the rest of that patient's log.
export function distributeKey(patientId: string, wrapped: string): OpDraft[] {
  return [event({ kind: "patientKey", id: patientId }, patientId, { wrapped })];
}

// Reserved scope, not the erased patient's: an operation in that scope would be
// erased by the very act it records. The patient id survives in the entity ref,
// which is the residual metadata erasure cannot take back. Correction is never
// erasure, so this administrative act is recorded rather than performed silently.
export function recordErasure(patientId: string, reason: string): OpDraft[] {
  const trimmed = reason.trim();
  if (trimmed === "") return [];
  return [event({ kind: "erasure", id: patientId }, WORKSPACE, { reason: trimmed })];
}

// Reserved scope, not a patient's: an actor isn't about any one patient, and
// landing in a patient's bucket would surface it on that patient's audit trail.
export function registerActor(actorId: string, name: string): OpDraft[] {
  return [attribute({ kind: "actor", id: actorId }, WORKSPACE, "name", name)];
}

// Reserved scope, like an erasure: the decision is about a device rather than a
// patient, and every other device has to be able to read it once this one is gone.
export function recordRevocation(replicaId: string, reason: string): OpDraft[] {
  const trimmed = reason.trim();
  if (trimmed === "") return [];
  return [event({ kind: "revocation", id: replicaId }, WORKSPACE, { reason: trimmed })];
}

// Named in the workspace scope like an actor: a device's own name is useless to
// the audit trail unless every other device can read it too.
export function registerDevice(replicaId: string, name: string): OpDraft[] {
  return [attribute({ kind: "device", id: replicaId }, WORKSPACE, "name", name)];
}

// Reserved scope, not either patient's: the decision is about two records at once,
// and a device must honour it without holding both patients' content keys.
// Which record survives is derived from the pair, so naming the wrong one here
// costs nothing.
export function decideSamePatient(survivorId: string, absorbedId: string): OpDraft[] {
  return [decideIdentity(ref(survivorId), WORKSPACE, ref(absorbedId), "same")];
}

export function decideDistinctPatients(oneId: string, otherId: string): OpDraft[] {
  return [decideIdentity(ref(oneId), WORKSPACE, ref(otherId), "distinct")];
}

export type SessionDraft = {
  readonly header: SessionPayload;
  readonly oag: OagPayload;
  readonly chimes: ChimesPayload;
  readonly lesions: LesionsPayload;
  readonly generalSigns: GeneralSignsPayload;
  readonly applications: readonly ApplicationPayload[];
  readonly hematology: ExamPayload;
  readonly photos: readonly PhotoPayload[];
};

// A blank application row: a site with every other field UNANSWERED.
export function blankApplication(site: string): ApplicationPayload {
  return {
    site,
    points: UNANSWERED,
    doseJoules: UNANSWERED,
    technique: UNANSWERED,
    laser: UNANSWERED,
    targetLesion: "",
    notes: "",
  };
}

// The header is exempt from every `isXFilled` predicate: its event is unconditional.
export function blankSessionDraft(): SessionDraft {
  return {
    header: {
      date: "",
      practitioner: "",
      complaint: "",
      indication: "tratamento",
      acceptability: "boa",
      oralHygiene: "",
      notes: "",
    },
    oag: {
      instrument: "oag",
      scores: Object.fromEntries(OAG_CATEGORIES.map((c) => [c.key, UNANSWERED])),
      notes: "",
    },
    chimes: {
      instrument: "chimes",
      answers: Object.fromEntries(CHIMES_QUESTIONS.map((q) => [q.key, UNANSWERED])),
      tookMedication: UNANSWERED,
      medicationForMouthPain: UNANSWERED,
      adultSeesSore: UNANSWERED,
    },
    lesions: {
      instrument: "lesoes",
      fundamental: [],
      other: "",
      mucositisGrade: UNANSWERED,
      description: "",
    },
    generalSigns: {
      instrument: "sinais_gerais",
      // Cast is safe: built from GENERAL_SIGNS, so every GeneralSignKey is present.
      signs: Object.fromEntries(
        GENERAL_SIGNS.map((s) => [s.key, { state: UNANSWERED, notes: "" }]),
      ) as Record<GeneralSignKey, { state: typeof UNANSWERED; notes: string }>,
    },
    // Starts empty: the form adds the sites that were actually irradiated,
    // rather than opening every catalog site as a blank form to scroll past.
    applications: [],
    hematology: {
      baselineDate: "",
      postChemoDate: "",
      values: Object.fromEntries(
        HEMATOLOGY_ANALYTES.map((a) => [a.key, { baseline: "", postChemo: "" }]),
      ),
    },
    photos: [],
  };
}

function isOagFilled(oag: OagPayload): boolean {
  return oag.notes !== "" || Object.values(oag.scores).some((s) => s !== UNANSWERED);
}

function isChimesFilled(chimes: ChimesPayload): boolean {
  return (
    chimes.tookMedication !== UNANSWERED ||
    chimes.medicationForMouthPain !== UNANSWERED ||
    chimes.adultSeesSore !== UNANSWERED ||
    Object.values(chimes.answers).some((a) => a !== UNANSWERED)
  );
}

function isLesionsFilled(lesions: LesionsPayload): boolean {
  return (
    lesions.fundamental.length > 0 ||
    lesions.other !== "" ||
    lesions.description !== "" ||
    lesions.mucositisGrade !== UNANSWERED
  );
}

function isGeneralSignsFilled(generalSigns: GeneralSignsPayload): boolean {
  return Object.values(generalSigns.signs).some((s) => s.state !== UNANSWERED || s.notes !== "");
}

// An unfilled instrument means "not assessed," never "assessed as zero."
function filledAssessments(draft: SessionDraft): AssessmentPayload[] {
  const out: AssessmentPayload[] = [];
  if (isOagFilled(draft.oag)) out.push(draft.oag);
  if (isChimesFilled(draft.chimes)) out.push(draft.chimes);
  if (isLesionsFilled(draft.lesions)) out.push(draft.lesions);
  if (isGeneralSignsFilled(draft.generalSigns)) out.push(draft.generalSigns);
  return out;
}

function isApplicationFilled(application: ApplicationPayload): boolean {
  return (
    application.points !== UNANSWERED ||
    application.doseJoules !== UNANSWERED ||
    application.technique !== UNANSWERED ||
    application.laser !== UNANSWERED ||
    application.targetLesion !== "" ||
    application.notes !== ""
  );
}

// A site label alone doesn't count as data; every row starts pre-labeled.
function filledApplications(draft: SessionDraft): ApplicationPayload[] {
  return draft.applications.filter(isApplicationFilled);
}

function hasExamData(exam: ExamPayload): boolean {
  return (
    exam.baselineDate !== "" ||
    exam.postChemoDate !== "" ||
    Object.values(exam.values).some((v) => v.baseline !== "" || v.postChemo !== "")
  );
}

// One event per filled instrument, never one document, so concurrent edits merge cleanly.
export function recordSession(patientId: string, draft: SessionDraft): OpDraft[] {
  const sessionId = newOpId() as string;
  const session = { kind: "session", id: sessionId };
  const drafts: OpDraft[] = [event(session, patientId, draft.header)];

  for (const a of filledAssessments(draft)) {
    drafts.push(
      event({ kind: "assessment", id: newOpId() as string }, patientId, {
        session: sessionId,
        ...a,
      }),
    );
  }
  for (const app of filledApplications(draft)) {
    drafts.push(
      event({ kind: "application", id: newOpId() as string }, patientId, {
        session: sessionId,
        ...app,
      }),
    );
  }
  if (hasExamData(draft.hematology)) {
    drafts.push(
      event({ kind: "exam", id: newOpId() as string }, patientId, {
        session: sessionId,
        ...draft.hematology,
      }),
    );
  }
  for (const p of draft.photos) {
    drafts.push(
      event({ kind: "photo", id: newOpId() as string }, patientId, { session: sessionId, ...p }),
    );
  }
  return drafts;
}

// Strips the session back-reference; the draft is already scoped to one session.
function withoutSessionRef<T>(payload: T): T {
  const fields = payload as unknown as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(fields).filter(([field]) => field !== "session"),
  ) as unknown as T;
}

// The recorded assessment for one instrument, or its blank default.
function assessmentOf<T extends AssessmentPayload>(
  assessments: readonly AssessmentPayload[],
  absent: T,
): T {
  return (assessments.find((a) => a.instrument === absent.instrument) as T | undefined) ?? absent;
}

type GeneralSign = GeneralSignsPayload["signs"][GeneralSignKey];

/**
 * Preserves any general-sign key beyond the three named ones — never silently drops
 * another clinician's observation. A missing named sign defaults to `state: UNANSWERED`,
 * never "normal"; a missing/non-string `notes` becomes `""`.
 */
function normalizedGeneralSigns(payload: GeneralSignsPayload): GeneralSignsPayload {
  const recorded = (payload.signs ?? {}) as Partial<Record<string, Partial<GeneralSign>>>;
  const named = Object.fromEntries(
    GENERAL_SIGNS.map((sign): [GeneralSignKey, GeneralSign] => {
      const value = recorded[sign.key];
      return [
        sign.key,
        {
          state: value?.state ?? UNANSWERED,
          notes: typeof value?.notes === "string" ? value.notes : "",
        },
      ];
    }),
  );
  const signs = { ...recorded, ...named } as Record<GeneralSignKey, GeneralSign>;
  return { ...payload, signs };
}

// Off-catalog sites are appended after the catalog rows; callers rely on that order.
function applicationRows(
  catalog: readonly ApplicationPayload[],
  recorded: readonly ApplicationPayload[],
): ApplicationPayload[] {
  const placed = new Set<ApplicationPayload>();
  const rows = catalog.map((row) => {
    const match = recorded.find((a) => a.site === row.site && !placed.has(a));
    if (!match) return row;
    placed.add(match);
    return match;
  });
  return [...rows, ...recorded.filter((a) => !placed.has(a))];
}

// `amendSession` diffs this draft against the original; a lost or reshaped field
// here becomes a correction nobody made.
export function draftFromSession(detail: SessionDetail): SessionDraft {
  const blank = blankSessionDraft();
  const assessments = detail.assessments.map((a) => withoutSessionRef(a.payload));
  return {
    header: detail.header.payload,
    oag: assessmentOf(assessments, blank.oag),
    chimes: assessmentOf(assessments, blank.chimes),
    lesions: assessmentOf(assessments, blank.lesions),
    generalSigns: normalizedGeneralSigns(assessmentOf(assessments, blank.generalSigns)),
    applications: applicationRows(
      blank.applications,
      detail.applications.map((a) => withoutSessionRef(a.payload)),
    ),
    hematology: detail.exam ? withoutSessionRef(detail.exam.payload) : blank.hematology,
    photos: detail.photos.map((p) => withoutSessionRef(p.payload)),
  };
}

// Structural equality, not text comparison — replicas don't preserve payload key order.
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => sameValue(item, b[i]));
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const fields = Object.keys(a);
  if (fields.length !== Object.keys(b).length) return false;
  return fields.every(
    (field) =>
      Object.hasOwn(b, field) &&
      sameValue((a as Record<string, unknown>)[field], (b as Record<string, unknown>)[field]),
  );
}

// `identity` reads the payload, never an operation id — the draft carries no ids to
// smuggle in as data.
type Instrument<T extends Readonly<Record<string, unknown>>> = {
  readonly kind: string;
  readonly recorded: readonly Recorded<T>[];
  readonly edited: readonly T[];
  readonly identity: (payload: T) => string;
  /** pt-BR: read by a human beside the retraction, in the audit trail */
  readonly reason: string;
};

// Recorded and edited differ -> replaces; edited only -> a new event; recorded only
// -> retracts. Removing a recorded value withdraws it, and is never a delete.
function reconcile<T extends Readonly<Record<string, unknown>>>(
  patientId: string,
  sessionId: string,
  instrument: Instrument<T>,
): OpDraft[] {
  const unmatched = new Map<string, Recorded<T>[]>();
  for (const original of instrument.recorded) {
    const key = instrument.identity(original.payload);
    const same = unmatched.get(key);
    if (same) same.push(original);
    else unmatched.set(key, [original]);
  }

  const drafts: OpDraft[] = [];
  for (const payload of instrument.edited) {
    const next = { session: sessionId, ...payload };
    const original = unmatched.get(instrument.identity(payload))?.shift();
    if (!original) {
      drafts.push(event({ kind: instrument.kind, id: newOpId() as string }, patientId, next));
    } else if (!sameValue(original.payload, next)) {
      drafts.push(amend(original.entity, patientId, original.opId, { replaces: next }));
    }
  }

  for (const leftover of unmatched.values()) {
    for (const original of leftover) {
      drafts.push(
        amend(original.entity, patientId, original.opId, {
          retracts: { reason: instrument.reason },
        }),
      );
    }
  }
  return drafts;
}

// Same photo = same content hash at the same captured instant.
function photoIdentity(photo: PhotoPayload): string {
  return `${photo.contentHash}@${photo.capturedAt}`;
}

// Never mutates or deletes: every original operation stays in the log. Instruments
// match by clinical identity (the draft carries no ids), so a renamed site reads as
// withdrawing the old one and recording a new one.
export function amendSession(
  sessionId: string,
  original: SessionDetail,
  edited: SessionDraft,
): OpDraft[] {
  const patientId = original.patientId;
  const drafts: OpDraft[] = [];

  // The header is the session event itself — only `replaces` applies, never a new
  // event or a retraction.
  if (!sameValue(original.header.payload, edited.header)) {
    drafts.push(
      amend(original.header.entity, patientId, original.header.opId, { replaces: edited.header }),
    );
  }

  drafts.push(
    ...reconcile(patientId, sessionId, {
      kind: "assessment",
      recorded: original.assessments,
      edited: filledAssessments(edited),
      identity: (a) => a.instrument,
      reason: "Avaliação retirada na correção da sessão.",
    }),
    ...reconcile(patientId, sessionId, {
      kind: "application",
      recorded: original.applications,
      edited: filledApplications(edited),
      identity: (a) => a.site,
      reason: "Aplicação retirada na correção da sessão.",
    }),
    ...reconcile(patientId, sessionId, {
      kind: "exam",
      recorded: original.exam ? [original.exam] : [],
      edited: hasExamData(edited.hematology) ? [edited.hematology] : [],
      identity: () => "hematologia",
      reason: "Exame retirado na correção da sessão.",
    }),
    ...reconcile(patientId, sessionId, {
      kind: "photo",
      recorded: original.photos,
      edited: edited.photos,
      identity: photoIdentity,
      reason: "Foto removida na correção da sessão.",
    }),
  );

  return drafts;
}

/**
 * Withdraws a whole session. Takes the projection rather than an id for the same
 * reason `retractDeath` takes op ids: a draft is a pure function and cannot read the
 * log to name the operations itself. Retracting the header alone would already hide
 * the session from every projection while each child event still stood in the log and
 * on the audit trail, so every operation the session owns is withdrawn.
 */
export function retractSession(detail: SessionDetail, reason: string): OpDraft[] {
  const trimmed = reason.trim();
  if (trimmed === "") return [];
  const owned: readonly Recorded<unknown>[] = [
    detail.header,
    ...detail.assessments,
    ...detail.applications,
    ...(detail.exam ? [detail.exam] : []),
    ...detail.photos,
  ];
  return owned.map((op) =>
    amend(op.entity, detail.patientId, op.opId, { retracts: { reason: trimmed } }),
  );
}
