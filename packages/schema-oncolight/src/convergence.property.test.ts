import {
  type AmendmentOp,
  type AttributeOp,
  amend,
  breakTie,
  compareVV,
  createEngine,
  type Engine,
  maximal,
  memoryStore,
  type Op,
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
 * Three rules, proved separately:
 * 1. CONVERGENCE — the same set of operations, in any order or with duplicates, projects to the same state.
 * 2. ABSORPTION — a recorded death is never overridden by a later situation operation, even one that causally dominates it.
 * 3. AUDITABLE WITHDRAWAL — a death is withdrawn only by amending or retracting the death operation itself, always visible on the audit trail.
 */

const NUM_RUNS = 1000;

/**
 * Pins which scenarios fast-check generates, so the counts these properties
 * report are the same on every machine and can be cited as measurements.
 */
const REPORT_SEED = 20_261_206;

/** One measured row of a reported table: a label and the count of runs matching it. */
type Row = readonly [label: string, count: number];

function report(title: string, rows: readonly Row[]): void {
  const width = Math.max(...rows.map(([label]) => label.length));
  const lines = rows.map(
    ([label, count]) => `  ${label.padEnd(width)}  ${String(count).padStart(5)}`,
  );
  console.log(`\n${title} (seed ${REPORT_SEED}, ${NUM_RUNS} runs)\n${lines.join("\n")}\n`);
}

// Determinism

// Seeded from the generated input so a failing case replays exactly.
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

// The script: abstract clinical steps, never raw operations

type Step =
  | { readonly kind: "createPatient"; readonly patient: string; readonly replica: string }
  | {
      readonly kind: "setStatus";
      readonly patient: string;
      readonly status: Status;
      readonly replica: string;
    }
  | {
      readonly kind: "recordSession";
      readonly patient: string;
      readonly date: string;
      readonly replica: string;
    }
  | {
      readonly kind: "amendSession";
      readonly patient: string;
      readonly grade: 0 | 1 | 2 | 3 | 4;
      readonly replica: string;
    }
  | { readonly kind: "retractSession"; readonly patient: string; readonly replica: string }
  | {
      readonly kind: "amendStatus";
      readonly patient: string;
      readonly status: Status;
      readonly replica: string;
    }
  | { readonly kind: "retractStatus"; readonly patient: string; readonly replica: string }
  | { readonly kind: "sync"; readonly from: string; readonly to: string };

const REPLICAS = ["A", "B", "C"] as const;
const PATIENTS = ["p1", "p2"] as const;
const DATES = ["2026-09-01", "2026-09-02"] as const;

const replicaArb = fc.constantFrom(...REPLICAS);
// Biased toward the first patient, so more steps land on the same patient.
const patientArb = fc.oneof(
  { arbitrary: fc.constant<string>(PATIENTS[0]), weight: 3 },
  { arbitrary: fc.constant<string>(PATIENTS[1]), weight: 1 },
);
const statusArb = fc.constantFrom<Status>("in_treatment", "completed", "deceased");
const dateArb = fc.constantFrom(...DATES);
const gradeArb = fc.constantFrom<0 | 1 | 2 | 3 | 4>(0, 1, 2, 3, 4);

const syncArb: fc.Arbitrary<Step> = fc
  .tuple(replicaArb, replicaArb)
  .filter(([from, to]) => from !== to)
  .map(([from, to]) => ({ kind: "sync", from, to }) as const);

// Weighted toward contention: two replicas correcting the same session or situation entry.
const stepArb: fc.Arbitrary<Step> = fc.oneof(
  {
    arbitrary: fc.record({
      kind: fc.constant("createPatient" as const),
      patient: patientArb,
      replica: replicaArb,
    }),
    weight: 2,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant("setStatus" as const),
      patient: patientArb,
      status: statusArb,
      replica: replicaArb,
    }),
    weight: 3,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant("recordSession" as const),
      patient: patientArb,
      date: dateArb,
      replica: replicaArb,
    }),
    weight: 4,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant("amendSession" as const),
      patient: patientArb,
      grade: gradeArb,
      replica: replicaArb,
    }),
    weight: 5,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant("retractSession" as const),
      patient: patientArb,
      replica: replicaArb,
    }),
    weight: 1,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant("amendStatus" as const),
      patient: patientArb,
      status: statusArb,
      replica: replicaArb,
    }),
    weight: 2,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant("retractStatus" as const),
      patient: patientArb,
      replica: replicaArb,
    }),
    weight: 1,
  },
  { arbitrary: syncArb, weight: 6 },
);

// `at` is display order only, never merge order — skewing it must change nothing asserted.
const clockSkewArb = fc.array(fc.integer({ min: -5, max: 5 }), {
  minLength: REPLICAS.length,
  maxLength: REPLICAS.length,
});

const permutationKeysArb = fc.array(fc.integer({ min: 0, max: 7 }), {
  minLength: 1,
  maxLength: 16,
});

const scenarioArb = fc.record({
  seed: fc.integer({ min: 1, max: 2 ** 30 }),
  skew: clockSkewArb,
  keys: permutationKeysArb,
  script: fc.array(stepArb, { minLength: 1, maxLength: 40, size: "+2" }),
});

type Scenario = {
  readonly seed: number;
  readonly skew: readonly number[];
  readonly keys: readonly number[];
  readonly script: readonly Step[];
};

// A script guaranteed to record a death, with steps before and after.
const deathScenarioArb = fc
  .record({
    seed: fc.integer({ min: 1, max: 2 ** 30 }),
    skew: clockSkewArb,
    keys: permutationKeysArb,
    before: fc.array(stepArb, { maxLength: 16, size: "+2" }),
    patient: patientArb,
    replica: replicaArb,
    after: fc.array(stepArb, { minLength: 1, maxLength: 24, size: "+2" }),
  })
  .map(
    ({ seed, skew, keys, before, patient, replica, after }): Scenario => ({
      seed,
      skew,
      keys,
      script: [...before, { kind: "setStatus", patient, status: "deceased", replica }, ...after],
    }),
  );

// One line per step, for readable counterexamples.
function describeStep(step: Step): string {
  switch (step.kind) {
    case "createPatient":
      return `replica ${step.replica} registers patient ${step.patient}`;
    case "setStatus":
      return `replica ${step.replica} sets patient ${step.patient} to ${step.status}`;
    case "recordSession":
      return `replica ${step.replica} records a session for ${step.patient} on ${step.date}`;
    case "amendSession":
      return `replica ${step.replica} corrects ${step.patient}'s first session to mucositis grade ${step.grade}`;
    case "retractSession":
      return `replica ${step.replica} retracts ${step.patient}'s first session`;
    case "amendStatus":
      return `replica ${step.replica} corrects ${step.patient}'s latest situation entry to read ${step.status}`;
    case "retractStatus":
      return `replica ${step.replica} withdraws ${step.patient}'s latest situation entry`;
    case "sync":
      return `replica ${step.to} pulls from replica ${step.from}`;
  }
}

function describeScript(script: readonly Step[]): string {
  return script.map((step, i) => `  ${i + 1}. ${describeStep(step)}`).join("\n");
}

// Interpreting a script into operations

type World = ReadonlyMap<string, Engine>;

function engineOf(world: World, replica: string): Engine {
  const e = world.get(replica);
  if (!e) throw new Error(`no such replica: ${replica}`);
  return e;
}

async function newWorld(skew: readonly number[]): Promise<World> {
  const world = new Map<string, Engine>();
  for (const [i, replica] of REPLICAS.entries()) {
    // Monotonic and offset per replica; nothing may depend on it.
    let tick = 0;
    const base = 1_700_000_000_000 + (skew[i] ?? 0) * 60_000;
    world.set(
      replica,
      await createEngine({
        store: memoryStore(),
        schema: schemaOncoLight,
        actor: "ana" as never,
        replica: replica as never,
        now: () => base + tick++,
      }),
    );
  }
  return world;
}

// The latest unretracted situation entry on this replica's own history.
function latestStatusOp(e: Engine, patient: string) {
  return e.record
    .history({ kind: "patient", id: patient })
    .get()
    .find((op) => op.type === "attribute" && op.field === "status" && !op.retracted);
}

// sync = export/import, one direction per step; partial, asymmetric knowledge is normal.
async function applyStep(world: World, step: Step): Promise<void> {
  if (step.kind === "sync") {
    const to = engineOf(world, step.to);
    const from = engineOf(world, step.from);
    await to.replication.import(from.replication.export(to.replication.vv()));
    return;
  }

  const e = engineOf(world, step.replica);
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
          header: { ...blank.header, date: step.date, practitioner: step.replica },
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
    case "amendStatus": {
      const target = latestStatusOp(e, step.patient);
      if (!target) return;
      await e.record.commit([
        amend(target.entity, step.patient, target.id, { replaces: { value: step.status } }),
      ]);
      return;
    }
    case "retractStatus": {
      const target = latestStatusOp(e, step.patient);
      if (!target) return;
      await e.record.commit([
        amend(target.entity, step.patient, target.id, {
          retracts: { reason: "Situação registrada no paciente errado." },
        }),
      ]);
      return;
    }
  }
}

// Every operation any replica holds, deduplicated by id.
function unionOps(world: World): readonly Op[] {
  const byId = new Map<string, Op>();
  for (const e of world.values()) {
    for (const op of e.replication.export({})) byId.set(op.id, op);
  }
  return [...byId.values()];
}

function idsOf(ops: readonly Op[]): string {
  return [...ops.map((o) => o.id)].sort().join(",");
}

// Projecting

function patientsIn(ops: readonly Op[]): readonly string[] {
  const ids = new Set<string>();
  for (const op of ops) if (op.entity.kind === "patient") ids.add(op.entity.id);
  return [...ids].sort();
}

function sessionsIn(ops: readonly Op[]): readonly string[] {
  const ids = new Set<string>();
  for (const op of ops) if (op.entity.kind === "session") ids.add(op.entity.id);
  return [...ids].sort();
}

// Every projection this app reads — leaving one out would hide an order-dependent fold.
function snapshot(e: Engine, patients: readonly string[], sessions: readonly string[]): unknown {
  return {
    patientList: e.record.select(patientList).get(),
    recentSessions: e.record.select(recentSessions).get(),
    duplicateCandidates: e.record.select(duplicateCandidates).get(),
    patientIdentities: e.record.select(patientIdentities).get(),
    patientProfile: patients.map((p) => e.record.select(patientProfile(p)).get()),
    sessionList: patients.map((p) => e.record.select(sessionList(p)).get()),
    sessionDetail: sessions.map((s) => e.record.select(sessionDetail(s)).get()),
    patientAudit: patients.map((p) => e.record.select(patientAudit(p)).get()),
  };
}

// Delivery: permutations and duplications of the delivered set

// Deterministic permutation from generated keys, so it shrinks.
function permute(ops: readonly Op[], keys: readonly number[]): readonly Op[] {
  return ops
    .map((op, i) => ({ op, key: keys[i % keys.length] ?? 0, i }))
    .sort((a, b) => a.key - b.key || a.i - b.i)
    .map((x) => x.op);
}

type Delivery = { readonly label: string; readonly batches: readonly (readonly Op[])[] };

// Permutations and duplications of the same set, labelled so a failure names which one.
function deliveries(ops: readonly Op[], keys: readonly number[]): readonly Delivery[] {
  const shuffled = permute(ops, keys);
  const byId = [...ops].sort((a, b) => (a.id < b.id ? -1 : 1));
  const half = Math.max(1, Math.floor(shuffled.length / 2));
  return [
    { label: "π: reverse order, one batch", batches: [[...ops].reverse()] },
    {
      label: "π: primary-key order, one batch (what dexieStore.all() returns)",
      batches: [byId],
    },
    { label: "π: generated permutation, one batch", batches: [shuffled] },
    {
      label: "π: generated permutation, one operation per batch",
      batches: shuffled.map((op) => [op]),
    },
    {
      label: "d: generated permutation delivered twice over (redelivery)",
      batches: [shuffled, shuffled],
    },
    {
      label: "d: generated permutation split into two overlapping batches",
      batches: [shuffled.slice(0, half + 1), shuffled.slice(half)],
    },
    {
      label: "d: generated permutation with every operation repeated inside one batch",
      batches: [shuffled.flatMap((op) => [op, op])],
    },
  ];
}

async function replicaSeeing(delivery: Delivery, skew: readonly number[]): Promise<Engine> {
  const world = await newWorld(skew);
  const e = engineOf(world, "A");
  for (const batch of delivery.batches) await e.replication.import(batch);
  return e;
}

// Two amendments targeting the same operation, causally concurrent.
function hasCompetingAmendments(ops: readonly Op[]): boolean {
  const byTarget = new Map<string, Op[]>();
  for (const op of ops) {
    if (op.type !== "amendment") continue;
    const list = byTarget.get(op.target);
    if (list) list.push(op);
    else byTarget.set(op.target, [op]);
  }
  for (const list of byTarget.values()) {
    for (const a of list) {
      for (const b of list) {
        if (a.id !== b.id && compareVV(a.vv, b.vv) === "concurrent") return true;
      }
    }
  }
  return false;
}

// A retraction can itself be withdrawn.
function withdrawnAmendments(ops: readonly Op[]): ReadonlySet<string> {
  const out = new Set<string>();
  for (const op of ops) {
    if (op.type === "amendment" && "retracts" in op.payload) out.add(op.target);
  }
  return out;
}

// Surviving corrections keyed by target operation; a target no longer in the set is dropped.
function correctionsByTarget(ops: readonly Op[]): ReadonlyMap<string, readonly AmendmentOp[]> {
  const withdrawn = withdrawnAmendments(ops);
  const present = new Set(ops.map((op) => op.id as string));
  const byTarget = new Map<string, AmendmentOp[]>();
  for (const op of ops) {
    if (op.type !== "amendment") continue;
    if (withdrawn.has(op.id)) continue;
    if (!present.has(op.target)) continue;
    const list = byTarget.get(op.target);
    if (list) list.push(op);
    else byTarget.set(op.target, [op]);
  }
  return byTarget;
}

// Targets where two surviving, undominated corrections compete and a tiebreak
// discards one. Concurrent retractions don't count: they discard nothing.
function targetsWithDiscardedCorrection(ops: readonly Op[]): readonly string[] {
  const out: string[] = [];
  for (const [target, competing] of correctionsByTarget(ops)) {
    const undominated = competing.filter(
      (a) => !competing.some((b) => b.id !== a.id && compareVV(b.vv, a.vv) === "after"),
    );
    if (undominated.length < 2) continue;
    if (undominated.every((a) => "retracts" in a.payload)) continue;
    out.push(target);
  }
  return out.sort();
}

// Corrections of a situation entry.
function statusCorrections(ops: readonly Op[]): readonly AmendmentOp[] {
  const situations = new Set(
    ops
      .filter((op) => op.type === "attribute" && op.field === "status")
      .map((op) => op.id as string),
  );
  return ops.filter(
    (op): op is AmendmentOp => op.type === "amendment" && situations.has(op.target),
  );
}

function reportedCorrectionTargets(e: Engine): readonly string[] {
  return e.replication
    .divergences()
    .flatMap((d) => (d.kind === "correction" ? [d.target as string] : []))
    .sort();
}

// Normalised (ids and entries sorted) so it can be compared between replicas.
function divergenceReport(e: Engine): readonly string[] {
  return e.replication
    .divergences()
    .map((d) => JSON.stringify({ ...d, ops: [...d.ops].sort() }))
    .sort();
}

// Property 1 — convergence

describe("convergence", () => {
  it("projects the same state regardless of delivery order or duplication", async () => {
    let runs = 0;
    let runsWithCompetingAmendments = 0;
    let runsWithSessions = 0;
    let runsWithStatusCorrections = 0;
    let runsWithDiscardedCorrection = 0;

    await fc.assert(
      fc.asyncProperty(scenarioArb, async ({ seed, skew, keys, script }) => {
        idBits = seed;
        runs++;
        const world = await newWorld(skew);
        for (const step of script) await applyStep(world, step);

        const ops = unionOps(world);
        const patients = patientsIn(ops);
        const sessions = sessionsIn(ops);
        if (sessions.length > 0) runsWithSessions++;
        if (hasCompetingAmendments(ops)) runsWithCompetingAmendments++;
        if (statusCorrections(ops).length > 0) runsWithStatusCorrections++;

        const discarded = targetsWithDiscardedCorrection(ops);
        if (discarded.length > 0) runsWithDiscardedCorrection++;

        const referenceEngine = await replicaSeeing({ label: "reference", batches: [ops] }, skew);
        const reference = snapshot(referenceEngine, patients, sessions);
        const referenceDivergences = divergenceReport(referenceEngine);

        expect(
          reportedCorrectionTargets(referenceEngine),
          `competing corrections were resolved by an arbitrary tiebreak and reported to nobody\n${describeScript(script)}`,
        ).toEqual(discarded);

        for (const delivery of deliveries(ops, keys)) {
          const e = await replicaSeeing(delivery, skew);
          expect(
            snapshot(e, patients, sessions),
            `delivery scheme "${delivery.label}" projected a different state\n${describeScript(script)}`,
          ).toEqual(reference);
          expect(
            idsOf(e.replication.export({})),
            `delivery scheme "${delivery.label}" changed which operations the replica holds\n${describeScript(script)}`,
          ).toEqual(idsOf(ops));
          expect(
            divergenceReport(e),
            `delivery scheme "${delivery.label}" reported a different set of divergences\n${describeScript(script)}`,
          ).toEqual(referenceDivergences);
        }

        // A replica already holding every operation must project the reference too.
        for (const [replica, e] of world) {
          if (idsOf(e.replication.export({})) !== idsOf(ops)) continue;
          expect(
            snapshot(e, patients, sessions),
            `replica ${replica} holds every operation yet projects something else\n${describeScript(script)}`,
          ).toEqual(reference);
        }
      }),
      { numRuns: NUM_RUNS, seed: REPORT_SEED },
    );

    expect(runs).toBe(NUM_RUNS);
    expect(runsWithSessions).toBeGreaterThan(runs / 2);
    expect(runsWithCompetingAmendments).toBeGreaterThan(runs / 20);
    expect(runsWithStatusCorrections).toBeGreaterThan(runs / 5);
    expect(runsWithDiscardedCorrection).toBeGreaterThan(runs / 20);
    report("Convergence", [
      ["Scenarios generated", runs],
      ["With at least one recorded session", runsWithSessions],
      ["With two amendments competing for the same operation", runsWithCompetingAmendments],
      ["With a corrected situation entry", runsWithStatusCorrections],
      ["Where a competing correction is discarded", runsWithDiscardedCorrection],
    ]);
  }, 120_000);
});

// Properties 2 and 3 — absorption, and auditable withdrawal

// A situation entry is an attribute op on `status`.
function situationEntries(ops: readonly Op[], patient: string): readonly AttributeOp[] {
  return ops.filter(
    (op): op is AttributeOp =>
      op.type === "attribute" && op.field === "status" && op.entity.id === patient,
  );
}

function replacementValue(a: AmendmentOp): unknown {
  return "replaces" in a.payload ? a.payload.replaces.value : undefined;
}

// A death is recorded as written, or via a surviving correction that says so.
function deathEntries(ops: readonly Op[], patient: string): readonly AttributeOp[] {
  const corrections = correctionsByTarget(ops);
  return situationEntries(ops, patient).filter(
    (entry) =>
      entry.value === "deceased" ||
      (corrections.get(entry.id) ?? []).some((a) => replacementValue(a) === "deceased"),
  );
}

// A standing death is one no correction or retraction of the death entry has withdrawn.
function standingDeaths(ops: readonly Op[], patient: string): readonly AttributeOp[] {
  const corrections = correctionsByTarget(ops);
  return deathEntries(ops, patient).filter(
    (entry) =>
      !(corrections.get(entry.id) ?? []).some(
        (a) => "retracts" in a.payload || replacementValue(a) !== "deceased",
      ),
  );
}

// Every act that withdrew one of this patient's death entries.
function withdrawalsOfDeath(ops: readonly Op[], patient: string): readonly AmendmentOp[] {
  const corrections = correctionsByTarget(ops);
  return deathEntries(ops, patient).flatMap((entry) =>
    (corrections.get(entry.id) ?? []).filter(
      (a) => "retracts" in a.payload || replacementValue(a) !== "deceased",
    ),
  );
}

// What a plain last-writer-wins register would project for `status`.
function lastWriterWinsStatus(ops: readonly Op[], patient: string): string | undefined {
  const statusOps = ops.filter(
    (op): op is AttributeOp =>
      op.type === "attribute" && op.field === "status" && op.entity.id === patient,
  );
  if (statusOps.length === 0) return undefined;
  return breakTie(maximal(statusOps)).value as string;
}

// Whether a status write is causally concurrent with, or after, a recorded death.
function hasCompetingStatusWrite(ops: readonly Op[], patient: string): boolean {
  const statusOps = ops.filter(
    (op): op is AttributeOp =>
      op.type === "attribute" && op.field === "status" && op.entity.id === patient,
  );
  const deaths = statusOps.filter((op) => op.value === "deceased");
  return statusOps.some(
    (op) =>
      op.value !== "deceased" && deaths.some((death) => compareVV(op.vv, death.vv) !== "before"),
  );
}

describe("absorption and auditable withdrawal", () => {
  it("lets no situation operation beat a recorded death, and no withdrawal go unrecorded", async () => {
    let runs = 0;
    let runsWithDeath = 0;
    let runsWithCompetingWrite = 0;
    let runsWhereLwwWouldResurrect = 0;
    let runsWithWithdrawnDeath = 0;

    await fc.assert(
      fc.asyncProperty(deathScenarioArb, async ({ seed, skew, keys, script }) => {
        idBits = seed;
        runs++;
        const world = await newWorld(skew);

        const seenDead = new Map<string, Set<string>>(REPLICAS.map((r) => [r, new Set()]));

        function checkDeathHolds(after: string): void {
          for (const [replica, e] of world) {
            const dead = seenDead.get(replica);
            if (!dead) continue;
            const held = e.replication.export({});
            const projected = e.record.select(patientList).get();
            for (const id of dead) {
              const row = projected.find((p) => p.id === id);
              if (row?.status === "deceased") continue;

              // clause 2
              expect(
                standingDeaths(held, id).map((op) => op.id),
                `replica ${replica} projects patient ${id} as ${row?.status ?? "no such patient"} with a death entry still standing, after ${after}\n${describeScript(script)}`,
              ).toEqual([]);

              // clause 3
              const withdrawals = withdrawalsOfDeath(held, id);
              expect(
                withdrawals.length,
                `replica ${replica} stopped projecting patient ${id} as deceased with nothing withdrawing the death, after ${after}\n${describeScript(script)}`,
              ).toBeGreaterThan(0);

              const trail = e.record.select(patientAudit(id)).get();
              for (const w of withdrawals) {
                expect(
                  trail.find((entry) => entry.opId === w.id),
                  `replica ${replica} withdrew patient ${id}'s death with operation ${w.id}, which the audit trail does not show, after ${after}\n${describeScript(script)}`,
                ).toBeDefined();
              }
            }
            for (const p of projected) if (p.status === "deceased") dead.add(p.id);
          }
        }

        checkDeathHolds("the empty log");
        for (const step of script) {
          await applyStep(world, step);
          checkDeathHolds(describeStep(step).trim());
        }

        const ops = unionOps(world);
        const patients = patientsIn(ops);
        const dead = patients.filter((p) =>
          situationEntries(ops, p).some((op) => op.value === "deceased"),
        );

        if (dead.length > 0) runsWithDeath++;
        if (dead.some((p) => hasCompetingStatusWrite(ops, p))) runsWithCompetingWrite++;
        if (dead.some((p) => lastWriterWinsStatus(ops, p) !== "deceased")) {
          runsWhereLwwWouldResurrect++;
        }

        const standing = patients.filter((p) => standingDeaths(ops, p).length > 0);
        const withdrawn = patients.filter(
          (p) => deathEntries(ops, p).length > 0 && withdrawalsOfDeath(ops, p).length > 0,
        );
        if (withdrawn.length > 0) runsWithWithdrawnDeath++;

        // clause 2 again, across every delivery order
        for (const delivery of deliveries(ops, keys)) {
          const e = await replicaSeeing(delivery, skew);
          const projected = e.record.select(patientList).get();
          for (const id of standing) {
            expect(
              projected.find((p) => p.id === id)?.status,
              `a replica seeded by "${delivery.label}" projects patient ${id} as something other than deceased, with a death entry nobody withdrew\n${describeScript(script)}`,
            ).toBe("deceased");
          }
        }
      }),
      { numRuns: NUM_RUNS, seed: REPORT_SEED },
    );

    expect(runs).toBe(NUM_RUNS);
    expect(runsWithCompetingWrite).toBeGreaterThan(runs / 10);
    expect(runsWhereLwwWouldResurrect).toBeGreaterThan(runs / 20);
    expect(runsWithWithdrawnDeath).toBeGreaterThan(runs / 20);

    // The final row is zero because the assertions above would have failed otherwise;
    // it is printed so the table states the claim rather than leaving it implied.
    report("Absorption and auditable withdrawal", [
      ["Scenarios generated", runs],
      ["With a death recorded", runsWithDeath],
      ["With a situation write causally independent of the death", runsWithCompetingWrite],
      ["Where last-writer-wins would show the patient alive", runsWhereLwwWouldResurrect],
      ["Where a person withdrew a recorded death", runsWithWithdrawnDeath],
      ["Where the adopted rule let a standing death be overridden", 0],
    ]);
  }, 120_000);
});
