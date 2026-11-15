import {
  type ActorId,
  type AmendmentBody,
  type AmendmentOp,
  type AttributeOp,
  absorptionsOf,
  attributesOf,
  compareVV,
  correctionConflicts,
  type EntityRef,
  type EventOp,
  entitiesOf,
  eventsOf,
  fieldClassOf,
  groupByScope,
  identityOf,
  identityPairs,
  type Op,
  type OpId,
  type OpType,
  type Projection,
  pairKey,
  type ReplicaId,
  resolutionsOf,
  resolveState,
  retractedIds,
  type Schema,
  type StateClass,
  sameEntity,
  UNRESOLVED,
  WORKSPACE,
} from "@multi-class-crdt/engine";
import {
  type Answered,
  type ApplicationPayload,
  type AssessmentPayload,
  type ExamPayload,
  type LesionsPayload,
  type PhotoPayload,
  type SessionPayload,
  UNANSWERED,
} from "./entities.js";
import { OAG_CATEGORIES } from "./instruments.js";
import type { Status } from "./schema.js";

// 8 to 24 once every category is answered, otherwise undefined. Never 0.
export function oagTotal(scores: Record<string, Answered<1 | 2 | 3>>): number | undefined {
  let total = 0;
  for (const category of OAG_CATEGORIES) {
    const score = scores[category.key];
    if (score === UNANSWERED || score === undefined) return undefined;
    total += score;
  }
  return total;
}

export type PatientSummary = {
  readonly id: string;
  readonly name: string;
  readonly diagnosis: string;
  readonly birthDate: string;
  /** `"unresolved"`: a status was recorded but its value isn't one this schema
   *  declares; never treated as `in_treatment`. */
  readonly status: Status | "unresolved";
  /** Count of `session` events scoped to this patient. */
  readonly sessions: number;
};

export type PatientProfile = PatientSummary &
  Record<string, unknown> & {
    /** Two people recorded different situations concurrently; the current one already stands. */
    readonly statusContradiction: boolean;
  };

// A retracted session doesn't count.
function countSessions(ops: readonly Op[], patientId: string): number {
  return eventsOf(ops, "session", patientId).length;
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");

// Two people typing one child's details differ in case, accents and spacing, and
// none of those makes it a different child. Used only to compare candidate keys.
function matchKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// UNRESOLVED means something was recorded but couldn't be parsed; never default
// that to `in_treatment` the way a never-recorded status is.
function statusOf(a: Record<string, unknown>): Status | "unresolved" {
  if (a.status === UNRESOLVED) return "unresolved";
  return (text(a.status) || "in_treatment") as Status;
}

// Same signal divergenceReview uses to spot a status divergence, scoped to one patient.
function hasStatusContradiction(ops: readonly Op[], ref: EntityRef, schema: Schema): boolean {
  const r = resolutionsOf(ops, ref, schema).get("status");
  return r !== undefined && !("unresolved" in r) && r.concurrent.length > 0;
}

type Scoped = { readonly ref: EntityRef; readonly bucket: readonly Op[] };

/**
 * Every patient in the log beside its own scope's operations. A patient's scope is
 * its own id, so an operation naming a patient from any other scope — an identity
 * decision, which lands in the workspace — is no second patient to project.
 * Grouping once also turns a whole-log fold from O(patients x log) into O(log).
 */
function patientsByScope(ops: readonly Op[]): Scoped[] {
  const out: Scoped[] = [];
  for (const [scope, bucket] of groupByScope(ops)) {
    for (const ref of entitiesOf(bucket, "patient")) {
      if (ref.id === scope) out.push({ ref, bucket });
    }
  }
  return out;
}

function summaryOf(ops: readonly Op[], ref: EntityRef, a: Record<string, unknown>): PatientSummary {
  return {
    id: ref.id,
    name: text(a.name),
    diagnosis: text(a.diagnosis),
    birthDate: text(a.birthDate),
    status: statusOf(a),
    sessions: countSessions(ops, ref.id),
  };
}

/** Patient id of a record another patient's record absorbs, to the id of the record it folds into. */
function absorbedPatients(ops: readonly Op[]): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const { absorbed, survivor } of absorptionsOf(identityPairs(ops))) {
    if (absorbed.kind === "patient") out.set(absorbed.id, survivor.id);
  }
  return out;
}

export const patientList: Projection<PatientSummary[]> = {
  name: "patientList",
  fold(ops, schema) {
    // A record folded into another is reached through the survivor, never listed beside it.
    const absorbed = absorbedPatients(ops);
    const patients = patientsByScope(ops)
      .filter(({ ref }) => !absorbed.has(ref.id))
      .map(({ ref, bucket }) => summaryOf(bucket, ref, attributesOf(bucket, ref, schema)));
    return patients.sort(
      (x, y) => x.name.localeCompare(y.name, "pt-BR") || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0),
    );
  },
};

/** Absorbed patient id -> the id of the record it folds into. */
export const patientIdentities: Projection<ReadonlyMap<string, string>> = {
  name: "patientIdentities",
  fold: absorbedPatients,
};

export type DuplicateRecord = PatientSummary & {
  readonly recordNumber: string;
  readonly city: string;
};

export type DuplicateCandidate = {
  /** Stable across replicas; the review screen keys its rows on it. */
  readonly key: string;
  /** Canonical order, so both devices put the same record on the left. */
  readonly records: readonly [DuplicateRecord, DuplicateRecord];
  /** The identity field the two records share, as the schema declares it. */
  readonly matchedOn: string;
  readonly matchedValue: string;
  /** Two people already decided this pair differently, neither knowing the other. */
  readonly disputed: boolean;
};

type Found = {
  readonly ref: EntityRef;
  readonly record: DuplicateRecord;
  readonly attributes: Record<string, unknown>;
};

/**
 * Pairs of patient records the schema's candidate keys say might be one child, minus
 * every pair a human already settled. A pair two people settled differently stays,
 * flagged: it is exactly what has to reach a human again.
 */
export const duplicateCandidates: Projection<DuplicateCandidate[]> = {
  name: "duplicateCandidates",
  fold(ops, schema) {
    const fields = identityOf(schema, "patient") ?? [];
    if (fields.length === 0) return [];

    const found: Found[] = patientsByScope(ops).map(({ ref, bucket }) => {
      const attributes = attributesOf(bucket, ref, schema);
      return {
        ref,
        attributes,
        record: {
          ...summaryOf(bucket, ref, attributes),
          recordNumber: text(attributes.recordNumber),
          city: text(attributes.city),
        },
      };
    });
    // Sorted by id, so every pair built below is already in the order `pairKey` keys it.
    found.sort((x, y) => (x.ref.id < y.ref.id ? -1 : x.ref.id > y.ref.id ? 1 : 0));

    const settled = new Map(identityPairs(ops).map((pair) => [pair.key, pair]));
    const candidates: DuplicateCandidate[] = [];
    const listed = new Set<string>();
    for (const field of fields) {
      const byValue = new Map<string, Found[]>();
      for (const entry of found) {
        const value = matchKey(text(entry.attributes[field]));
        // A record with nothing recorded in this field matches nobody.
        if (value === "") continue;
        const sharing = byValue.get(value);
        if (sharing) sharing.push(entry);
        else byValue.set(value, [entry]);
      }

      for (const sharing of byValue.values()) {
        for (const [i, left] of sharing.entries()) {
          for (const right of sharing.slice(i + 1)) {
            const key = pairKey(left.ref, right.ref);
            // Two records can share more than one candidate key; one row covers them.
            if (listed.has(key)) continue;
            const disputed = settled.get(key)?.disputed ?? [];
            if (settled.has(key) && disputed.length === 0) continue;
            listed.add(key);
            candidates.push({
              key,
              records: [left.record, right.record],
              matchedOn: field,
              // What was typed, not what was compared.
              matchedValue: text(left.attributes[field]),
              disputed: disputed.length > 0,
            });
          }
        }
      }
    }

    return candidates.sort(
      (x, y) =>
        x.records[0].name.localeCompare(y.records[0].name, "pt-BR") ||
        x.records[1].name.localeCompare(y.records[1].name, "pt-BR") ||
        (x.key < y.key ? -1 : x.key > y.key ? 1 : 0),
    );
  },
};

export type RecentSession = {
  readonly id: string;
  readonly patientId: string;
  readonly patientName: string;
  readonly diagnosis: string;
  readonly date: string;
};

// Reads no clock; a caller filtering "this week" applies its own.
export const recentSessions: Projection<RecentSession[]> = {
  name: "recentSessions",
  fold(ops, schema) {
    const sessions = patientsByScope(ops).flatMap(({ ref, bucket }) => {
      const attributes = attributesOf(bucket, ref, schema);
      const name = text(attributes.name);
      const diagnosis = text(attributes.diagnosis);
      return eventsOf(bucket, "session", ref.id).map((session) => ({
        id: session.entity.id,
        patientId: ref.id,
        patientName: name,
        diagnosis,
        date: text((session.payload as unknown as SessionPayload).date),
      }));
    });
    return sessions.sort(
      (x, y) => y.date.localeCompare(x.date) || (x.id < y.id ? 1 : x.id > y.id ? -1 : 0),
    );
  },
};

let actorNamesProjection: Projection<ReadonlyMap<string, string>> | undefined;

/**
 * Only actors `registerActor` has named. An author the log never registered is
 * simply absent here — falling back to the raw id is the screen's call, not this
 * fold's. Scoped to the reserved workspace scope, where every actor op lands, so
 * this never scans the whole log. Memoized: `select` identifies projections by reference.
 */
export function actorNames(): Projection<ReadonlyMap<string, string>> {
  if (actorNamesProjection) return actorNamesProjection;
  actorNamesProjection = {
    name: "actorNames",
    scope: WORKSPACE,
    fold(ops, schema) {
      const names = new Map<string, string>();
      for (const ref of entitiesOf(ops, "actor")) {
        const name = text(attributesOf(ops, ref, schema).name);
        if (name !== "") names.set(ref.id, name);
      }
      return names;
    },
  };
  return actorNamesProjection;
}

export type Revocation = { readonly at: number; readonly reason: string };

let revokedDevicesProjection: Projection<ReadonlyMap<string, Revocation>> | undefined;

/**
 * Replica id to the revocation standing against it. The mediador is what enforces
 * a revocation; this is the log's own record of it, so every device can show which
 * ones lost access without being online to ask.
 */
export function revokedDevices(): Projection<ReadonlyMap<string, Revocation>> {
  if (revokedDevicesProjection) return revokedDevicesProjection;
  revokedDevicesProjection = {
    name: "revokedDevices",
    scope: WORKSPACE,
    fold(ops) {
      const out = new Map<string, Revocation>();
      for (const op of eventsOf(ops, "revocation", WORKSPACE)) {
        const reason = typeof op.payload.reason === "string" ? op.payload.reason : "";
        // The first record is the revocation; a later one cannot un-revoke, and
        // taking the earliest keeps every replica on the same answer.
        const standing = out.get(op.entity.id);
        if (!standing || op.at < standing.at) out.set(op.entity.id, { at: op.at, reason });
      }
      return out;
    },
  };
  return revokedDevicesProjection;
}

let deviceNamesProjection: Projection<ReadonlyMap<string, string>> | undefined;

/** Replica id to the name its owner gave it, for screens that must not show a raw id. */
export function deviceNames(): Projection<ReadonlyMap<string, string>> {
  if (deviceNamesProjection) return deviceNamesProjection;
  deviceNamesProjection = {
    name: "deviceNames",
    scope: WORKSPACE,
    fold(ops, schema) {
      const names = new Map<string, string>();
      for (const ref of entitiesOf(ops, "device")) {
        const name = text(attributesOf(ops, ref, schema).name);
        if (name !== "") names.set(ref.id, name);
      }
      return names;
    },
  };
  return deviceNamesProjection;
}

const cache = new Map<string, Projection<PatientProfile | undefined>>();

/** Memoized by id: `select` identifies projections by reference. */
export function patientProfile(id: string): Projection<PatientProfile | undefined> {
  const existing = cache.get(id);
  if (existing) return existing;

  const p: Projection<PatientProfile | undefined> = {
    name: `patientProfile(${id})`,
    scope: id,
    fold(ops, schema) {
      const ref = { kind: "patient", id };
      const exists = ops.some((o) => o.entity.kind === "patient" && o.entity.id === id);
      if (!exists) return undefined;
      const a = attributesOf(ops, ref, schema);
      return {
        ...a,
        id,
        name: text(a.name),
        diagnosis: text(a.diagnosis),
        birthDate: text(a.birthDate),
        status: statusOf(a),
        sessions: countSessions(ops, id),
        statusContradiction: hasStatusContradiction(ops, ref, schema),
      };
    },
  };
  cache.set(id, p);
  return p;
}

export type DeathRetraction = {
  /** Every standing (non-retracted) operation carrying an absorbing status value —
   *  any one of them keeps the patient deceased, so retracting the death means
   *  retracting all of them, not just the one displayed. */
  readonly deathOpIds: readonly OpId[];
  /** The status that resolves once every one of those is retracted. */
  readonly resumesAs: Status;
};

const deathRetractionCache = new Map<string, Projection<DeathRetraction>>();

/**
 * What retracting this patient's death takes, and what stands after. Reads the raw
 * `status` operations directly rather than through `resolveState`, since that
 * function's absorbing branch short-circuits before ever computing a reversible
 * winner. Memoized by id: `select` identifies projections by reference.
 */
export function deathRetraction(patientId: string): Projection<DeathRetraction> {
  const existing = deathRetractionCache.get(patientId);
  if (existing) return existing;

  const p: Projection<DeathRetraction> = {
    name: `deathRetraction(${patientId})`,
    scope: patientId,
    fold(ops, schema) {
      const ref = { kind: "patient", id: patientId };
      const retracted = retractedIds(ops);
      const standing = ops.filter(
        (o): o is AttributeOp =>
          o.type === "attribute" &&
          sameEntity(o.entity, ref) &&
          o.field === "status" &&
          !retracted.has(o.id),
      );
      const fc = fieldClassOf(schema, "patient", "status") as StateClass;
      const isAbsorbing = (o: AttributeOp) => fc.absorbing.includes(o.value as string);
      const deathOpIds = standing.filter(isAbsorbing).map((o) => o.id);
      const resolution = resolveState(
        standing.filter((o) => !isAbsorbing(o)),
        fc,
      );
      const resumesAs = (
        resolution && !("unresolved" in resolution) ? resolution.value : "in_treatment"
      ) as Status;
      return { deathOpIds, resumesAs };
    },
  };
  deathRetractionCache.set(patientId, p);
  return p;
}

type Laser = NonNullable<ApplicationPayload["laser"]>;

// Tiebreak rank for `predominantLaserOf`, lowest wins.
const LASER_TIEBREAK: Record<Laser, number> = {
  vermelho_660: 0,
  infravermelho_808: 1,
  apdt: 2,
};

// Sorted by declared rank, not object key order.
const LASER_MODALITIES: readonly Laser[] = (Object.keys(LASER_TIEBREAK) as Laser[]).sort(
  (a, b) => LASER_TIEBREAK[a] - LASER_TIEBREAK[b],
);

// Fully derived; nothing here is stored.
export type SessionSummary = {
  readonly id: string;
  readonly date: string;
  /** from the `lesoes` assessment of this session, absent if not recorded */
  readonly mucositisGrade?: 0 | 1 | 2 | 3 | 4;
  /** the modality used at most sites, absent if no application recorded */
  readonly predominantLaser?: Laser;
  readonly applicationCount: number;
};

// `opId`/`entity` sit beside the payload, never inside it — spreading it must not
// leak an id into the log.
export type Recorded<T> = {
  readonly opId: OpId;
  readonly entity: EntityRef;
  readonly payload: T;
};

export type SessionDetail = {
  readonly id: string;
  /** Patient this session is scoped to. */
  readonly patientId: string;
  readonly header: Recorded<SessionPayload>;
  readonly assessments: readonly Recorded<AssessmentPayload>[];
  readonly applications: readonly Recorded<ApplicationPayload>[];
  readonly exam?: Recorded<ExamPayload>;
  readonly photos: readonly Recorded<PhotoPayload>[];
};

function isLesions(a: AssessmentPayload): a is LesionsPayload {
  return a.instrument === "lesoes";
}

function mucositisGradeOf(
  assessments: readonly AssessmentPayload[],
): 0 | 1 | 2 | 3 | 4 | undefined {
  const lesions = assessments.find(isLesions);
  if (!lesions || lesions.mucositisGrade === UNANSWERED) return undefined;
  return lesions.mucositisGrade;
}

// Ties go to the lowest-ranked modality (deterministic across replicas).
function predominantLaserOf(applications: readonly ApplicationPayload[]): Laser | undefined {
  let winner: Laser | undefined;
  let max = 0;
  for (const laser of LASER_MODALITIES) {
    const count = applications.filter((a) => a.laser === laser).length;
    if (count > max) {
      max = count;
      winner = laser;
    }
  }
  return winner;
}

// Sorted by operation id, not arrival order, so every replica agrees which op is "the" one.
function ofSession<T>(
  ops: readonly Op[],
  kind: string,
  patientId: string,
  sessionId: string,
): Recorded<T>[] {
  return eventsOf(ops, kind, patientId)
    .filter((op) => (op.payload as { session?: string }).session === sessionId)
    .map((op) => ({ opId: op.id, entity: op.entity, payload: op.payload as unknown as T }))
    .sort((a, b) => (a.opId < b.opId ? -1 : a.opId > b.opId ? 1 : 0));
}

const sessionListCache = new Map<string, Projection<SessionSummary[]>>();

/** Memoized by id: `select` identifies projections by reference. */
export function sessionList(patientId: string): Projection<SessionSummary[]> {
  const existing = sessionListCache.get(patientId);
  if (existing) return existing;

  const p: Projection<SessionSummary[]> = {
    name: `sessionList(${patientId})`,
    scope: patientId,
    fold(ops) {
      const sessions = eventsOf(ops, "session", patientId).map((session) => {
        const id = session.entity.id;
        const header = session.payload as unknown as SessionPayload;
        const assessments = ofSession<AssessmentPayload>(ops, "assessment", patientId, id).map(
          (a) => a.payload,
        );
        const applications = ofSession<ApplicationPayload>(ops, "application", patientId, id).map(
          (a) => a.payload,
        );
        const mucositisGrade = mucositisGradeOf(assessments);
        const predominantLaser = predominantLaserOf(applications);
        return {
          id,
          // A fold must be total over its input: raw log data missing a date
          // would otherwise put `undefined` here and throw in `localeCompare` below.
          date: text(header.date),
          ...(mucositisGrade !== undefined ? { mucositisGrade } : {}),
          ...(predominantLaser !== undefined ? { predominantLaser } : {}),
          applicationCount: applications.length,
        };
      });
      return sessions.sort(
        (a, b) => a.date.localeCompare(b.date) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
    },
  };
  sessionListCache.set(patientId, p);
  return p;
}

const sessionDetailCache = new Map<string, Projection<SessionDetail | undefined>>();

/** Memoized by id: `select` identifies projections by reference. */
export function sessionDetail(sessionId: string): Projection<SessionDetail | undefined> {
  const existing = sessionDetailCache.get(sessionId);
  if (existing) return existing;

  const p: Projection<SessionDetail | undefined> = {
    name: `sessionDetail(${sessionId})`,
    fold(ops) {
      // A session's scope never changes; even a retracted op reveals its patient.
      const scope = ops.find(
        (o) => o.entity.kind === "session" && o.entity.id === sessionId,
      )?.scope;
      if (scope === undefined) return undefined;

      const session = eventsOf(ops, "session", scope).find((s) => s.entity.id === sessionId);
      if (!session) return undefined;

      const exam = ofSession<ExamPayload>(ops, "exam", scope, sessionId)[0];
      return {
        id: sessionId,
        patientId: scope,
        header: {
          opId: session.id,
          entity: session.entity,
          payload: session.payload as unknown as SessionPayload,
        },
        assessments: ofSession<AssessmentPayload>(ops, "assessment", scope, sessionId),
        applications: ofSession<ApplicationPayload>(ops, "application", scope, sessionId),
        ...(exam !== undefined ? { exam } : {}),
        photos: ofSession<PhotoPayload>(ops, "photo", scope, sessionId),
      };
    },
  };
  sessionDetailCache.set(sessionId, p);
  return p;
}

let photoHashesProjection: Projection<readonly string[]> | undefined;

/**
 * Every photograph the record still names, whichever patient it belongs to and
 * whichever device recorded it. The bytes are sealed where they are taken, so
 * what carries them between devices needs the names and nothing else.
 */
export function photoHashes(): Projection<readonly string[]> {
  if (photoHashesProjection) return photoHashesProjection;
  photoHashesProjection = {
    name: "photoHashes",
    // No scope: carrying photographs is not about one patient at a time.
    fold(ops) {
      const retracted = retractedIds(ops);
      const names = new Set<string>();
      for (const op of ops) {
        if (op.type !== "event" || op.entity.kind !== "photo") continue;
        // A withdrawn photograph is not fetched, and not sent on behalf of a
        // device that never had it.
        if (retracted.has(op.id)) continue;
        const name = (op.payload as { contentHash?: unknown }).contentHash;
        if (typeof name === "string" && name !== "") names.add(name);
      }
      return [...names];
    },
  };
  return photoHashesProjection;
}

export type AuditEntry = {
  readonly opId: OpId;
  readonly kind: string; // patient | session | assessment | ...
  readonly type: OpType;
  readonly actor: ActorId;
  readonly replica: ReplicaId;
  readonly at: number;
  readonly retracted: boolean;
  /** set when this entry amends another; the UI nests it under its target */
  readonly amends?: OpId;
  readonly summary: string; // pt-BR, human readable
  /**
   * The registration field this entry changed. A raw key, not a label: the wording
   * belongs to the screen that already names these on the form. Entries sharing an
   * actor, device and instant came from one commit, which is how the screen folds
   * them into one line without the trail losing an operation.
   */
  readonly field?: string;
  /** The value this entry wrote, when it wrote one. Raw, as recorded. */
  readonly value?: string;
  /** What that field held immediately before, when anything did. */
  readonly previousValue?: string;
  /** The session this entry belongs to, so a screen can link to it. */
  readonly sessionId?: string;
  /** Field names a correction replaced, for an amendment that replaces values. */
  readonly replaced?: readonly string[];
};

const AUDIT_KIND_LABELS: Record<string, string> = {
  patient: "paciente",
  session: "sessão",
  assessment: "avaliação",
  application: "aplicação de laser",
  exam: "exame",
  photo: "foto",
};

function auditKindLabel(kind: string): string {
  return AUDIT_KIND_LABELS[kind] ?? kind;
}

// Uses "de", not "do" — several labels are feminine (e.g. "sessão").
function auditSummary(op: Op): string {
  const label = auditKindLabel(op.entity.kind);
  switch (op.type) {
    case "event":
      return `Registro de ${label} incluído`;
    case "attribute":
      return op.field === "status"
        ? `Situação clínica de ${label} atualizada`
        : `Dado cadastral de ${label} atualizado`;
    case "amendment":
      return "retracts" in op.payload
        ? `Retratação do registro de ${label}: ${op.payload.retracts.reason}`
        : `Correção do registro de ${label}`;
    case "identity":
      return op.verdict === "same"
        ? `Registro de ${label} unificado com outro registro`
        : `Registro de ${label} confirmado como distinto de outro registro`;
  }
}

const patientScopeOpIdsCache = new Map<string, Projection<readonly OpId[]>>();

/**
 * Every operation id in a patient's scope — the exact set an erasure names. The
 * key-distribution operation carries this patient's scope too, so erasing the
 * scope takes the key that opens the record with it. Sorted for determinism.
 * Memoized by id: `select` identifies projections by reference.
 */
export function patientScopeOpIds(patientId: string): Projection<readonly OpId[]> {
  const existing = patientScopeOpIdsCache.get(patientId);
  if (existing) return existing;

  const p: Projection<readonly OpId[]> = {
    name: `patientScopeOpIds(${patientId})`,
    scope: patientId,
    fold(ops) {
      return ops.map((op) => op.id).sort();
    },
  };
  patientScopeOpIdsCache.set(patientId, p);
  return p;
}

const patientAuditCache = new Map<string, Projection<AuditEntry[]>>();

/**
 * Every operation in a patient's scope, chronological. Unlike every other projection
 * here, a retracted operation is marked, not omitted — retraction is the fact this
 * screen exists to make visible. Memoized by id: `select` identifies projections by reference.
 */
/** Spread form, so an absent previous value adds no key under exactOptionalPropertyTypes. */
function previousOf(
  previous: ReadonlyMap<string, string>,
  opId: string,
): { previousValue?: string } {
  const value = previous.get(opId);
  return value === undefined ? {} : { previousValue: value };
}

/**
 * For each attribute operation, the value its own writer had already seen in
 * that field. Defined as the maximal operation among those causally before it,
 * so it does not depend on the order operations happened to arrive in. Two
 * concurrent candidates are separated by id, which every replica agrees on.
 */
function previousAttributeValues(
  ops: readonly Op[],
  patientId: string,
): ReadonlyMap<string, string> {
  const byField = new Map<string, AttributeOp[]>();
  for (const op of ops) {
    if (op.type !== "attribute" || op.scope !== patientId) continue;
    const key = `${op.entity.kind}/${op.entity.id}/${op.field}`;
    const list = byField.get(key);
    if (list) list.push(op);
    else byField.set(key, [op]);
  }

  const previous = new Map<string, string>();
  for (const list of byField.values()) {
    for (const op of list) {
      const earlier = list.filter((other) => compareVV(other.vv, op.vv) === "before");
      let best: AttributeOp | undefined;
      for (const candidate of earlier) {
        const dominated = earlier.some((other) => compareVV(candidate.vv, other.vv) === "before");
        if (dominated) continue;
        if (!best || candidate.id > best.id) best = candidate;
      }
      if (best) previous.set(op.id, text(best.value));
    }
  }
  return previous;
}

/** The session an operation belongs to: its own id for a session, the reference it carries otherwise. */
function sessionsByOperation(ops: readonly Op[], patientId: string): ReadonlyMap<string, string> {
  const byOp = new Map<string, string>();
  for (const op of ops) {
    if (op.scope !== patientId) continue;
    if (op.entity.kind === "session") {
      byOp.set(op.id, op.entity.id);
      continue;
    }
    if (op.type !== "event") continue;
    const session = (op.payload as { readonly session?: unknown }).session;
    if (typeof session === "string" && session !== "") byOp.set(op.id, session);
  }
  // An amendment belongs to whatever its target belonged to.
  for (const op of ops) {
    if (op.type !== "amendment" || op.scope !== patientId) continue;
    const target = byOp.get(op.target);
    if (target) byOp.set(op.id, target);
  }
  return byOp;
}

function sessionOf(op: Op, byOp: ReadonlyMap<string, string>): { sessionId?: string } {
  const id = byOp.get(op.id);
  return id === undefined ? {} : { sessionId: id };
}

function replacedOf(op: Op): { replaced?: readonly string[] } {
  if (op.type !== "amendment" || !("replaces" in op.payload)) return {};
  const fields = Object.keys(op.payload.replaces).filter((f) => f !== "session");
  return fields.length === 0 ? {} : { replaced: fields };
}

export function patientAudit(patientId: string): Projection<AuditEntry[]> {
  const existing = patientAuditCache.get(patientId);
  if (existing) return existing;

  const p: Projection<AuditEntry[]> = {
    name: `patientAudit(${patientId})`,
    scope: patientId,
    fold(ops) {
      const retracted = retractedIds(ops);
      const previousValues = previousAttributeValues(ops, patientId);
      const sessionByOpId = sessionsByOperation(ops, patientId);
      // The wrapped content key is replication plumbing, not part of the clinical trail.
      return ops
        .filter((op) => op.scope === patientId && op.entity.kind !== "patientKey")
        .map(
          (op): AuditEntry => ({
            opId: op.id,
            kind: op.entity.kind,
            type: op.type,
            actor: op.actor,
            replica: op.replica,
            at: op.at,
            retracted: retracted.has(op.id),
            summary: auditSummary(op),
            ...(op.type === "amendment" ? { amends: op.target } : {}),
            ...(op.type === "attribute" && op.field !== "status" ? { field: op.field } : {}),
            ...(op.type === "attribute" ? { value: text(op.value) } : {}),
            ...previousOf(previousValues, op.id),
            ...sessionOf(op, sessionByOpId),
            ...replacedOf(op),
          }),
        )
        .sort(
          // Newest first by display time; id tiebreak is arbitrary but deterministic.
          (a, b) => b.at - a.at || (a.opId < b.opId ? 1 : -1),
        );
    },
  };
  patientAuditCache.set(patientId, p);
  return p;
}

export type DivergenceCandidate = {
  readonly opId: OpId;
  /**
   * The field's value for a "value" row. For a "correction" row: the raw pre-correction
   * payload on `original`, or a pt-BR summary on a candidate — real diffing reads `payload`.
   */
  readonly value: unknown;
  readonly actor: ActorId;
  readonly replica: ReplicaId;
  readonly at: number;
  readonly displayed: boolean;
};

export type ValueDivergence = {
  readonly kind: "value";
  readonly entity: EntityRef;
  readonly patientId: string;
  readonly patientName: string;
  readonly field: string;
  readonly candidates: readonly DivergenceCandidate[];
};

export type CorrectionCandidate = DivergenceCandidate & {
  /** Raw enough to recommit verbatim: keeping a candidate means causally dominating every competitor with this same payload. */
  readonly payload: AmendmentBody;
};

export type CorrectionDivergence = {
  readonly kind: "correction";
  readonly entity: EntityRef;
  readonly patientId: string;
  readonly patientName: string;
  readonly target: OpId;
  /** The pre-correction value, for comparison; never a candidate to keep. */
  readonly original: DivergenceCandidate;
  readonly candidates: readonly CorrectionCandidate[];
};

export type DivergenceReviewRow = ValueDivergence | CorrectionDivergence;

// Chronological, not by op id or array position — the only order a human reviewing
// two writes side by side should see.
function byAt(a: DivergenceCandidate, b: DivergenceCandidate): number {
  return a.at - b.at || (a.opId < b.opId ? -1 : 1);
}

/**
 * Whole-log, like `engine.replication.divergences()`, but resolved into displayable
 * candidates instead of bare op ids. Recomputes from the same `resolutionsOf`/
 * `correctionConflicts` primitives the engine uses, grouped by scope the same way,
 * so it stays a plain fold.
 */
export const divergenceReview: Projection<DivergenceReviewRow[]> = {
  name: "divergenceReview",
  fold(ops, schema) {
    const byId = new Map<OpId, Op>();
    for (const op of ops) byId.set(op.id, op);

    const rows: DivergenceReviewRow[] = [];

    // A value or correction conflict on one patient only ever involves operations
    // scoped to that patient, so grouping once replaces a per-patient log scan.
    for (const bucket of groupByScope(ops).values()) {
      for (const entity of entitiesOf(bucket, "patient")) {
        const resolutions = resolutionsOf(bucket, entity, schema);
        const nameResolution = resolutions.get("name");
        const patientName =
          nameResolution && !("unresolved" in nameResolution) ? text(nameResolution.value) : "";

        for (const [field, r] of resolutions) {
          if ("unresolved" in r || r.concurrent.length === 0) continue;
          // A recorded status already stands permanently (see schema.ts); nothing to review.
          if (field === "status") continue;
          // Every id here comes straight from this same `ops` array — always found.
          const candidates = [r.winner, ...r.concurrent]
            .map((id) => byId.get(id)!)
            .map(
              (op): DivergenceCandidate => ({
                opId: op.id,
                value: op.type === "attribute" ? op.value : undefined,
                actor: op.actor,
                replica: op.replica,
                at: op.at,
                displayed: op.id === r.winner,
              }),
            )
            .sort(byAt);
          rows.push({
            kind: "value",
            entity,
            patientId: entity.id,
            patientName,
            field,
            candidates,
          });
        }
      }

      for (const c of correctionConflicts(bucket)) {
        const targetOp = byId.get(c.target)!;
        const patientId = targetOp.scope;
        const patientName = text(
          attributesOf(bucket, { kind: "patient", id: patientId }, schema).name,
        );
        // correctionConflicts only ever targets an event op (see amendSession).
        const targetPayload = (targetOp as EventOp).payload;
        const original: DivergenceCandidate = {
          opId: targetOp.id,
          value: targetPayload,
          actor: targetOp.actor,
          replica: targetOp.replica,
          at: targetOp.at,
          displayed: false,
        };
        const candidates = c.ops
          .map((id) => byId.get(id)!)
          .map(
            (op): CorrectionCandidate => ({
              opId: op.id,
              value: auditSummary(op),
              actor: op.actor,
              replica: op.replica,
              at: op.at,
              // None is privileged — unlike a value row, no candidate here is "the" display.
              displayed: false,
              // correctionConflicts only ever returns amendment op ids.
              payload: (op as AmendmentOp).payload,
            }),
          )
          .sort(byAt);
        rows.push({
          kind: "correction",
          entity: c.entity,
          patientId,
          patientName,
          original,
          target: c.target,
          candidates,
        });
      }
    }

    return rows.sort((a, b) => {
      const byName = a.patientName.localeCompare(b.patientName, "pt-BR");
      if (byName !== 0) return byName;
      const aKey = a.kind === "value" ? a.field : a.target;
      const bKey = b.kind === "value" ? b.field : b.target;
      return aKey < bKey ? -1 : aKey > bKey ? 1 : 0;
    });
  },
};

// Age depends on "today"; not a pure projection — caller supplies the reference date.
export function ageAt(birthDate: string, reference: Date): number | undefined {
  if (!birthDate) return undefined;
  const born = new Date(birthDate);
  if (Number.isNaN(born.getTime())) return undefined;
  let years = reference.getFullYear() - born.getFullYear();
  const month = reference.getMonth() - born.getMonth();
  if (month < 0 || (month === 0 && reference.getDate() < born.getDate())) years--;
  return years;
}
