/**
 * Benchmark, not a test: the filename keeps it out of `vitest run`.
 * `pnpm -s bench > docs/bench-projecao.md` from the repo root.
 */
import {
  createEngine,
  type Engine,
  memoryStore,
  type Op,
  type OpDraft,
  type Projection,
} from "@multi-class-crdt/engine";
import type { ApplicationPayload, ExamPayload, GeneralSignKey, PhotoPayload } from "./entities.js";
import {
  CHIMES_QUESTIONS,
  FUNDAMENTAL_LESIONS,
  HEMATOLOGY_ANALYTES,
  OAG_CATEGORIES,
} from "./instruments.js";
import {
  blankSessionDraft,
  changeStatus,
  createPatient,
  recordSession,
  type SessionDraft,
} from "./intents.js";
import {
  divergenceReview,
  patientAudit,
  patientList,
  patientProfile,
  recentSessions,
} from "./projections.js";
import { schemaOncoLight } from "./schema.js";

// Node globals this package's ES2022 lib does not declare.
declare const performance: { now(): number };
declare const process: {
  readonly version: string;
  memoryUsage(): { readonly heapUsed: number };
};

const SIZES = [1_000, 10_000, 50_000, 150_000] as const;
const SESSIONS_PER_PATIENT = 20;
/** One in this many patients receives a concurrent status write from a second replica. */
const DIVERGENT_EVERY = 50;
/** Sample size for the per-patient projections. */
const SAMPLES = 5;
/** A measurement that takes longer than this is not attempted at the next size up. */
const BUDGET_MS = 120_000;

// Synthetic log

function isoDate(dayOffset: number): string {
  return new Date(Date.UTC(2026, 0, 1) + dayOffset * 86_400_000).toISOString().slice(0, 10);
}

/** Every instrument filled, every site applied: 19 operations, the measured session size. */
function fullSession(n: number): SessionDraft {
  const blank = blankSessionDraft();
  const signs = Object.fromEntries(
    (["pele", "apetite", "disposicao"] as GeneralSignKey[]).map((key, i) => [
      key,
      { state: (n + i) % 3 === 0 ? "alterado" : "normal", notes: "" },
    ]),
  ) as Record<GeneralSignKey, { state: "normal" | "alterado"; notes: string }>;
  const values = Object.fromEntries(
    HEMATOLOGY_ANALYTES.map((a) => [a.key, { baseline: "3,9", postChemo: "3,4" }]),
  ) satisfies ExamPayload["values"];
  return {
    header: {
      ...blank.header,
      date: isoDate(n % 365),
      practitioner: "Extensionista de odontologia",
      complaint: "Ardência leve ao mastigar.",
      oralHygiene: "Bochecho com solução salina três vezes ao dia.",
    },
    oag: {
      ...blank.oag,
      scores: Object.fromEntries(
        OAG_CATEGORIES.map((c, i) => [c.key, (((n + i) % 3) + 1) as 1 | 2 | 3]),
      ),
      notes: "Mucosa jugal levemente revestida.",
    },
    chimes: {
      ...blank.chimes,
      answers: Object.fromEntries(CHIMES_QUESTIONS.map((q, i) => [q.key, (n + i) % 6])),
      tookMedication: n % 2 === 0,
      medicationForMouthPain: n % 3 === 0,
      adultSeesSore: "sim",
    },
    lesions: {
      ...blank.lesions,
      fundamental: [FUNDAMENTAL_LESIONS[n % FUNDAMENTAL_LESIONS.length] ?? "Úlcera"],
      mucositisGrade: (n % 5) as 0 | 1 | 2 | 3 | 4,
      description: "Eritema leve em mucosa jugal direita.",
    },
    generalSigns: { instrument: "sinais_gerais", signs },
    applications: blank.applications.map(
      (a, i): ApplicationPayload => ({
        ...a,
        points: 2,
        doseJoules: 4,
        technique: i % 2 === 0 ? "continuo" : "varredura",
        laser: i % 3 === 0 ? "vermelho_660" : "infravermelho_808",
      }),
    ),
    hematology: {
      baselineDate: isoDate(n % 365),
      postChemoDate: isoDate((n % 365) + 7),
      values,
    },
    photos: (["antes", "depois"] as const).map(
      (moment): PhotoPayload => ({
        moment,
        contentHash: `${moment}-${n}`,
        width: 1024,
        height: 768,
        capturedAt: 1_700_000_000_000 + n,
      }),
    ),
  };
}

function patientFields(i: number) {
  return {
    name: `Paciente ${String(i).padStart(5, "0")}`,
    recordNumber: `FBM-${String(i).padStart(5, "0")}`,
    birthDate: isoDate(-4000 - (i % 2000)),
    diagnosis: "Leucemia linfoblástica aguda (LLA)",
    treatmentStart: isoDate(i % 365),
    city: "Campinas",
  };
}

async function newEngine(store = memoryStore(), replica = "A"): Promise<Engine> {
  let tick = 0;
  return createEngine({
    store,
    schema: schemaOncoLight,
    actor: "ana" as never,
    replica: replica as never,
    now: () => 1_700_000_000_000 + tick++,
  });
}

type Snapshot = {
  readonly target: number;
  readonly ops: readonly Op[];
  readonly patients: string[];
};

/**
 * One pass, snapshotted at each target: patients are independent, so any prefix
 * cut at a patient boundary is itself a causally closed log.
 */
async function generate(): Promise<Snapshot[]> {
  const engine = await newEngine();
  // Empty log, so its writes are causally concurrent with everything the first replica holds.
  const other = await newEngine(memoryStore(), "B");
  const snapshots: Snapshot[] = [];
  const patients: string[] = [];
  const pending = [...SIZES];
  let total = 0;
  let session = 0;

  async function commit(drafts: readonly OpDraft[]): Promise<void> {
    await engine.record.commit(drafts);
    total += drafts.length;
  }

  for (let i = 0; pending.length > 0; i++) {
    const id = `p${String(i).padStart(5, "0")}`;
    patients.push(id);
    await commit(createPatient(id, patientFields(i)));
    await commit(changeStatus(id, "in_treatment"));
    for (let s = 0; s < SESSIONS_PER_PATIENT; s++) {
      await commit(recordSession(id, fullSession(session++)));
    }
    if (i % DIVERGENT_EVERY === 0) {
      await other.record.commit(changeStatus(id, "completed"));
      total += (await engine.replication.import(other.replication.export({}))).applied;
    }
    while (pending.length > 0 && total >= pending[0]!) {
      pending.shift();
      snapshots.push({
        target: total,
        ops: engine.replication.export({}),
        patients: [...patients],
      });
    }
  }
  return snapshots;
}

// Measurement

function median(xs: readonly number[]): number {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function timed(f: () => unknown): number {
  const t0 = performance.now();
  f();
  return performance.now() - t0;
}

function heapAfterGc(): number {
  (globalThis as { gc?: () => void }).gc?.();
  return process.memoryUsage().heapUsed;
}

/** Spread across the id space: the first patient's operations sit at the head of the log, the last at its tail. */
function sampleIds(patients: readonly string[]): string[] {
  const step = Math.max(1, Math.floor(patients.length / SAMPLES));
  const out: string[] = [];
  for (let i = 0; i < patients.length && out.length < SAMPLES; i += step) out.push(patients[i]!);
  return out;
}

type Row = Record<string, number | undefined>;

async function measure(snapshot: Snapshot, skip: ReadonlySet<string>): Promise<Row> {
  const row: Row = { ops: snapshot.ops.length };

  const constructions: number[] = [];
  for (let i = 0; i < 3; i++) {
    const store = memoryStore(snapshot.ops);
    constructions.push(await timedAsync(() => newEngine(store)));
  }
  row.construct = median(constructions);

  const engine = await newEngine(memoryStore(snapshot.ops));
  const ids = sampleIds(snapshot.patients);
  const each = (p: (id: string) => Projection<unknown>) =>
    ids.reduce((sum, id) => sum + timed(() => engine.record.select(p(id)).get()), 0) / ids.length;
  row.patientProfile = each(patientProfile);
  row.patientAudit = each(patientAudit);

  row.patientList = timed(() => engine.record.select(patientList).get());
  if (!skip.has("recentSessions")) {
    row.recentSessions = timed(() => engine.record.select(recentSessions).get());
  }
  if (!skip.has("divergenceReview")) {
    row.divergenceReview = timed(() => engine.record.select(divergenceReview).get());
  }
  if (!skip.has("divergences")) {
    row.divergences = timed(() => engine.replication.divergences());
  }

  return row;
}

async function timedAsync(f: () => Promise<unknown>): Promise<number> {
  const t0 = performance.now();
  await f();
  return performance.now() - t0;
}

async function memoryOf(snapshot: Snapshot): Promise<{ log: number; engine: number }> {
  const before = heapAfterGc();
  const ops = snapshot.ops.map((o) => ({ ...o }));
  const afterLog = heapAfterGc();
  const engine = await newEngine(memoryStore(ops));
  const afterEngine = heapAfterGc();
  // Read both so neither is collected before it is weighed.
  if (ops.length === 0 || engine.replication.vv() === undefined) throw new Error("unreachable");
  return { log: afterLog - before, engine: afterEngine - afterLog };
}

// Report

function ms(v: number | undefined): string {
  if (v === undefined) return `> ${(BUDGET_MS / 1000).toFixed(0)} s, not attempted`;
  return v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${v.toFixed(2)} ms`;
}

function mb(bytes: number): string {
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

function table(header: readonly string[], rows: readonly (readonly string[])[]): string {
  return [
    `| ${header.join(" | ")} |`,
    `|${header.map(() => "---").join("|")}|`,
    ...rows.map((r) => `| ${r.join(" | ")} |`),
  ].join("\n");
}

const METRICS = [
  ["construct", "`createEngine` (load from store)"],
  ["patientProfile", "`patientProfile(id)` — single entity"],
  ["patientAudit", "`patientAudit(id)` — single entity"],
  ["patientList", "`patientList` — whole log"],
  ["recentSessions", "`recentSessions` — whole log"],
  ["divergenceReview", "`divergenceReview` — whole log"],
  ["divergences", "`replication.divergences()` — whole log"],
] as const;

const lines: string[] = [];
const snapshots = await generate();

// Warm the JIT on the smallest log so the first measured size is not the outlier.
await measure(snapshots[0]!, new Set());

const rows: Row[] = [];
const skip = new Set<string>();
for (const snapshot of snapshots) {
  const row = await measure(snapshot, skip);
  for (const [key] of METRICS) {
    const v = row[key];
    if (v !== undefined && v > BUDGET_MS) skip.add(key);
  }
  rows.push(row);
}

const bytesPerOp = JSON.stringify(snapshots[0]!.ops).length / snapshots[0]!.ops.length;
const memory = await memoryOf(snapshots[snapshots.length - 1]!);

lines.push("# Custo de projeção — medições");
lines.push("");
lines.push(`Node ${process.version}. \`pnpm -s bench > docs/bench-projecao.md\`.`);
lines.push("");
lines.push(
  `Synthetic log from the real \`schema-oncolight\` intents: ${SESSIONS_PER_PATIENT} fully filled sessions per patient ` +
    `(19 operations each), plus 7 registration operations, so ~387 operations per patient. ` +
    `One patient in ${DIVERGENT_EVERY} carries a concurrent status write from a second replica. ` +
    `Operation size: ${bytesPerOp.toFixed(0)} bytes of JSON.`,
);
lines.push("");
lines.push(
  table(
    ["measurement", ...rows.map((r) => `${(r.ops ?? 0).toLocaleString("en-US")} ops`)],
    METRICS.map(([key, label]) => [label, ...rows.map((r) => ms(r[key]))]),
  ),
);
lines.push("");
lines.push(
  `Patients: ${rows.map((r, i) => `${snapshots[i]!.patients.length} at ${(r.ops ?? 0).toLocaleString("en-US")} ops`).join(", ")}.`,
);
lines.push("");
lines.push("## Scaling");
lines.push("");
lines.push(
  table(
    [
      "measurement",
      ...rows.slice(1).map((r, i) => `x${((r.ops ?? 1) / (rows[i]?.ops ?? 1)).toFixed(1)} ops`),
    ],
    METRICS.map(([key, label]) => [
      label,
      ...rows.slice(1).map((r, i) => {
        const prev = rows[i]?.[key];
        const cur = r[key];
        return prev === undefined || cur === undefined ? "—" : `x${(cur / prev).toFixed(1)}`;
      }),
    ]),
  ),
);
lines.push("");
lines.push("## Memory");
lines.push("");
lines.push(
  `At ${(snapshots[snapshots.length - 1]!.ops.length).toLocaleString("en-US")} operations: ` +
    `${mb(memory.log)} retained by the operation array alone, ` +
    `${mb(memory.engine)} more by the engine built over it.`,
);
lines.push("");

console.log(lines.join("\n"));
