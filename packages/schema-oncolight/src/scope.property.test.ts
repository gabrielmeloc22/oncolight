import {
  amend,
  correctionConflicts,
  createEngine,
  type Divergence,
  type Engine,
  type EntityRef,
  entitiesOf,
  memoryStore,
  type Op,
  type Projection,
  resolutionsOf,
  sameEntity,
} from "@multi-class-crdt/engine";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  amendSession,
  blankSessionDraft,
  changeStatus,
  createPatient,
  draftFromSession,
  recordSession,
} from "./intents.js";
import {
  divergenceReview,
  duplicateCandidates,
  patientAudit,
  patientIdentities,
  patientList,
  patientProfile,
  recentSessions,
  sessionDetail,
  sessionList,
} from "./projections.js";
import { type Status, schemaOncoLight } from "./schema.js";

/**
 * The safety argument for indexing operations by scope: a projection that declares
 * a scope must fold that bucket to exactly what folding the whole log gives, and
 * the engine's divergence report must match the unindexed whole-log algorithm.
 */

const NUM_RUNS = 300;

let idBits = 1;

function seededRandomValues(target: Uint8Array): Uint8Array {
  for (let i = 0; i < target.length; i++) {
    idBits ^= idBits << 13;
    idBits ^= idBits >>> 17;
    idBits ^= idBits << 5;
    idBits >>>= 0;
    target[i] = idBits & 0xff;
  }
  return target;
}

beforeAll(() => {
  vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementation(
    seededRandomValues as typeof crypto.getRandomValues,
  );
});

afterAll(() => {
  vi.restoreAllMocks();
});

type Step =
  | { readonly kind: "createPatient"; readonly patient: string; readonly replica: string }
  | {
      readonly kind: "setStatus";
      readonly patient: string;
      readonly status: Status;
      readonly replica: string;
    }
  | { readonly kind: "recordSession"; readonly patient: string; readonly replica: string }
  | {
      readonly kind: "amendSession";
      readonly patient: string;
      readonly grade: 0 | 1 | 2 | 3 | 4;
      readonly replica: string;
    }
  | { readonly kind: "retractSession"; readonly patient: string; readonly replica: string }
  | { readonly kind: "sync"; readonly from: string; readonly to: string };

// Three patients, so an operation leaking in from another scope is visible.
const REPLICAS = ["A", "B", "C"] as const;
const PATIENTS = ["p1", "p2", "p3"] as const;

const replicaArb = fc.constantFrom(...REPLICAS);
const patientArb = fc.constantFrom<string>(...PATIENTS);

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  fc.record({
    kind: fc.constant("createPatient" as const),
    patient: patientArb,
    replica: replicaArb,
  }),
  fc.record({
    kind: fc.constant("setStatus" as const),
    patient: patientArb,
    status: fc.constantFrom<Status>("in_treatment", "completed", "deceased"),
    replica: replicaArb,
  }),
  fc.record({
    kind: fc.constant("recordSession" as const),
    patient: patientArb,
    replica: replicaArb,
  }),
  fc.record({
    kind: fc.constant("amendSession" as const),
    patient: patientArb,
    grade: fc.constantFrom<0 | 1 | 2 | 3 | 4>(0, 1, 2, 3, 4),
    replica: replicaArb,
  }),
  fc.record({
    kind: fc.constant("retractSession" as const),
    patient: patientArb,
    replica: replicaArb,
  }),
  fc
    .tuple(replicaArb, replicaArb)
    .filter(([from, to]) => from !== to)
    .map(([from, to]) => ({ kind: "sync", from, to }) as const),
);

const scenarioArb = fc.record({
  seed: fc.integer({ min: 1, max: 2 ** 30 }),
  script: fc.array(stepArb, { minLength: 1, maxLength: 30, size: "+2" }),
});

async function newWorld(): Promise<ReadonlyMap<string, Engine>> {
  const world = new Map<string, Engine>();
  for (const [i, replica] of REPLICAS.entries()) {
    let tick = 0;
    world.set(
      replica,
      await createEngine({
        store: memoryStore(),
        schema: schemaOncoLight,
        actor: "ana" as never,
        replica: replica as never,
        now: () => 1_700_000_000_000 + i * 60_000 + tick++,
      }),
    );
  }
  return world;
}

async function applyStep(world: ReadonlyMap<string, Engine>, step: Step): Promise<void> {
  if (step.kind === "sync") {
    const to = world.get(step.to)!;
    const from = world.get(step.from)!;
    await to.replication.import(from.replication.export(to.replication.vv()));
    return;
  }
  const e = world.get(step.replica)!;
  switch (step.kind) {
    case "createPatient":
      await e.record.commit(
        createPatient(step.patient, {
          name: `Paciente ${step.patient}`,
          recordNumber: step.patient,
          diagnosis: `Cadastro feito em ${step.replica}`,
        }),
      );
      return;
    case "setStatus":
      await e.record.commit(changeStatus(step.patient, step.status));
      return;
    case "recordSession": {
      const blank = blankSessionDraft();
      await e.record.commit(
        recordSession(step.patient, {
          ...blank,
          header: { ...blank.header, date: "2026-09-01", practitioner: step.replica },
          lesions: { ...blank.lesions, mucositisGrade: 1 },
        }),
      );
      return;
    }
    case "amendSession": {
      const target = e.record.select(sessionList(step.patient)).get()[0];
      if (!target) return;
      const detail = e.record.select(sessionDetail(target.id)).get();
      if (!detail) return;
      const draft = draftFromSession(detail);
      await e.record.commit(
        amendSession(target.id, detail, {
          ...draft,
          lesions: { ...draft.lesions, mucositisGrade: step.grade },
        }),
      );
      return;
    }
    case "retractSession": {
      const target = e.record.select(sessionList(step.patient)).get()[0];
      if (!target) return;
      const detail = e.record.select(sessionDetail(target.id)).get();
      if (!detail) return;
      await e.record.commit([
        amend(detail.header.entity, step.patient, detail.header.opId, {
          retracts: { reason: "Sessão registrada no paciente errado." },
        }),
      ]);
      return;
    }
  }
}

async function logOf(script: readonly Step[]): Promise<readonly Op[]> {
  const world = await newWorld();
  for (const step of script) await applyStep(world, step);
  const byId = new Map<string, Op>();
  for (const e of world.values()) for (const op of e.replication.export({})) byId.set(op.id, op);
  return [...byId.values()];
}

function sessionsIn(ops: readonly Op[]): string[] {
  const ids = new Set<string>();
  for (const op of ops) if (op.entity.kind === "session") ids.add(op.entity.id);
  return [...ids].sort();
}

/** Every projection this package exposes, including one keyed on a patient nobody recorded. */
function allProjections(ops: readonly Op[]): Projection<unknown>[] {
  const patients = [...PATIENTS, "p-never-recorded"];
  return [
    patientList,
    recentSessions,
    divergenceReview,
    duplicateCandidates,
    patientIdentities,
    ...patients.map(patientProfile),
    ...patients.map(sessionList),
    ...patients.map(patientAudit),
    ...sessionsIn(ops).map(sessionDetail),
  ];
}

// Order is not part of the divergence contract; the set is.
function normalised(divergences: readonly Divergence[]): string[] {
  return divergences.map((d) => JSON.stringify({ ...d, ops: [...d.ops].sort() })).sort();
}

/** The whole-log algorithm the engine used before the index: every entity resolved against every operation. */
function referenceDivergences(ops: readonly Op[]): string[] {
  const entities: EntityRef[] = [];
  for (const kind of new Set(ops.map((o) => o.entity.kind))) {
    entities.push(...entitiesOf(ops, kind));
  }
  const out: Divergence[] = [];
  for (const entity of entities) {
    for (const [field, r] of resolutionsOf(ops, entity, schemaOncoLight)) {
      if ("unresolved" in r || r.concurrent.length === 0) continue;
      out.push({ kind: "value", entity, field, ops: [r.winner, ...r.concurrent] });
    }
  }
  for (const c of correctionConflicts(ops)) {
    if (!entities.some((e) => sameEntity(e, c.entity))) continue;
    out.push({ kind: "correction", entity: c.entity, target: c.target, ops: c.ops });
  }
  return normalised(out);
}

describe("scope", () => {
  it("folds a declared scope to exactly what folding the whole log gives", async () => {
    let scopedProjections = 0;
    await fc.assert(
      fc.asyncProperty(scenarioArb, async ({ seed, script }) => {
        idBits = seed;
        const ops = await logOf(script);
        for (const p of allProjections(ops)) {
          if (p.scope === undefined) continue;
          scopedProjections++;
          const bucket = ops.filter((o) => o.scope === p.scope);
          expect(p.fold(bucket, schemaOncoLight)).toEqual(p.fold(ops, schemaOncoLight));
        }
      }),
      { numRuns: NUM_RUNS },
    );
    expect(scopedProjections).toBeGreaterThan(NUM_RUNS);
  });

  it("reports the same divergences as the unindexed whole-log algorithm", async () => {
    let runsWithDivergences = 0;
    await fc.assert(
      fc.asyncProperty(scenarioArb, async ({ seed, script }) => {
        idBits = seed;
        const ops = await logOf(script);
        const e = await createEngine({
          store: memoryStore(ops),
          schema: schemaOncoLight,
          actor: "ana" as never,
          replica: "D" as never,
        });
        const reported = normalised(e.replication.divergences());
        if (reported.length > 0) runsWithDivergences++;
        expect(reported).toEqual(referenceDivergences(ops));
      }),
      { numRuns: NUM_RUNS },
    );
    // A run that never diverged would compare two empty reports and prove nothing.
    expect(runsWithDivergences).toBeGreaterThan(0);
  });
});
