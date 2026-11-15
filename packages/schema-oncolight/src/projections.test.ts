import {
  amend,
  attribute,
  createEngine,
  event,
  memoryStore,
  type Op,
  type OpDraft,
  type Projection,
  resolutionsOf,
  type Schema,
} from "@multi-class-crdt/engine";
import { describe, expect, it } from "vitest";
import { type Answered, UNANSWERED } from "./entities.js";
import { OAG_CATEGORIES } from "./instruments.js";
import {
  changeStatus,
  createPatient,
  decideDistinctPatients,
  decideSamePatient,
  registerActor,
  retractDeath,
  updatePatient,
} from "./intents.js";
import {
  actorNames,
  ageAt,
  deathRetraction,
  divergenceReview,
  duplicateCandidates,
  oagTotal,
  patientAudit,
  patientIdentities,
  patientList,
  patientProfile,
  photoHashes,
  recentSessions,
  sessionDetail,
  sessionList,
} from "./projections.js";
import { schemaOncoLight } from "./schema.js";

const engine = () =>
  createEngine({
    store: memoryStore(),
    schema: schemaOncoLight,
    actor: "ana" as never,
    replica: "a" as never,
    now: () => 1_000,
  });

// Commits drafts into a fresh engine and exposes a synchronous `project` —
// mirrors intents.test.ts's helper of the same name.
async function engineWith(drafts: readonly OpDraft[]) {
  const e = await engine();
  await e.record.commit(drafts);
  return { project: <T>(p: Projection<T>) => e.record.select(p).get() };
}

describe("patientList", () => {
  it("lists patients with name and status", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana", diagnosis: "LLA" }));
    await e.record.commit(changeStatus("p1", "in_treatment"));
    expect(e.record.select(patientList).get()).toEqual([
      expect.objectContaining({ id: "p1", name: "Ana", status: "in_treatment", sessions: 0 }),
    ]);
  });

  it("counts sessions as a projection, never as a stored field", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit([
      event({ kind: "session", id: "s1" }, "p1", { data: "2026-09-01" }),
      event({ kind: "session", id: "s2" }, "p1", { data: "2026-09-03" }),
    ]);
    expect(e.record.select(patientList).get()[0]?.sessions).toBe(2);
  });

  it("sorts by name", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p2", { name: "Lucas" }));
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    expect(
      e.record
        .select(patientList)
        .get()
        .map((p) => p.name),
    ).toEqual(["Ana", "Lucas"]);
  });

  it("a status with no declared candidate does not silently become in_treatment", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit([
      attribute({ kind: "patient", id: "p1" }, "p1", "status", "em_remissao"),
    ]);
    expect(e.record.select(patientList).get()[0]?.status).toBe("unresolved");
  });
});

describe("patientProfile", () => {
  it("returns all resolved attributes", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana", city: "Santos" }));
    await e.record.commit(createPatient("p1", { city: "Sao Paulo" }));
    const p = e.record.select(patientProfile("p1")).get();
    expect(p).toMatchObject({ name: "Ana", city: "Sao Paulo" });
  });

  it("returns undefined for a nonexistent patient", async () => {
    const e = await engine();
    expect(e.record.select(patientProfile("does-not-exist")).get()).toBeUndefined();
  });

  it("deceased is not reverted by a later write", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit(changeStatus("p1", "deceased"));
    await e.record.commit(changeStatus("p1", "in_treatment"));
    expect(e.record.select(patientProfile("p1")).get()?.status).toBe("deceased");
  });

  it("relapse works: completed goes back to in treatment", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit(changeStatus("p1", "completed"));
    await e.record.commit(changeStatus("p1", "in_treatment"));
    expect(e.record.select(patientProfile("p1")).get()?.status).toBe("in_treatment");
  });

  it("a status with no declared candidate does not silently become in_treatment", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    // Not reachable through `changeStatus` (typed to `Status`): stands in for a
    // value this schema version doesn't declare.
    await e.record.commit([
      attribute({ kind: "patient", id: "p1" }, "p1", "status", "em_remissao"),
    ]);
    const status = e.record.select(patientProfile("p1")).get()?.status;
    expect(status).not.toBe("in_treatment");
    expect(status).toBe("unresolved");
  });

  it("flags a contradictory status without picking a side, and stays quiet when there is none", async () => {
    const a = await createEngine({
      store: memoryStore(),
      schema: schemaOncoLight,
      actor: "ana" as never,
      replica: "a" as never,
    });
    await a.record.commit(createPatient("p1", { name: "Ana" }));
    await a.record.commit(changeStatus("p1", "completed"));
    const b = await createEngine({
      store: memoryStore(),
      schema: schemaOncoLight,
      actor: "bruna" as never,
      replica: "b" as never,
    });
    await b.record.commit(changeStatus("p1", "in_treatment"));
    await a.replication.import(b.replication.export({}));

    expect(a.record.select(patientProfile("p1")).get()?.statusContradiction).toBe(true);

    await a.record.commit(createPatient("p2", { name: "Lucas" }));
    await a.record.commit(changeStatus("p2", "in_treatment"));
    expect(a.record.select(patientProfile("p2")).get()?.statusContradiction).toBe(false);
  });
});

/**
 * A recorded death is absorbing: no later situation write overrides it. It is
 * withdrawn only by an explicit retraction or correction of the death entry,
 * always visible on the audit trail.
 */
describe("a recorded death", () => {
  const ref = { kind: "patient", id: "p1" };

  function replica(id: string, now: () => number = () => 1_000) {
    return createEngine({
      store: memoryStore(),
      schema: schemaOncoLight,
      actor: "ana" as never,
      replica: id as never,
      now,
    });
  }

  // The attribute op that recorded the death.
  function deathEntry(e: Awaited<ReturnType<typeof replica>>) {
    const op = e.record
      .history(ref)
      .get()
      .find((o) => o.type === "attribute" && o.field === "status" && o.value === "deceased");
    if (!op) throw new Error("expected a recorded death");
    return op;
  }

  it("is not beaten by a discharge written by somebody who had already seen it", async () => {
    // b sees the death, then writes a discharge anyway — that write causally
    // dominates the death.
    const a = await replica("a");
    await a.record.commit(createPatient("p1", { name: "Ana" }));
    await a.record.commit(changeStatus("p1", "deceased"));

    const b = await replica("b");
    await b.replication.import(a.replication.export({}));
    await b.record.commit(changeStatus("p1", "in_treatment"));
    await a.replication.import(b.replication.export(a.replication.vv()));

    expect(a.record.select(patientProfile("p1")).get()?.status).toBe("deceased");
    expect(b.record.select(patientProfile("p1")).get()?.status).toBe("deceased");
  });

  it("is withdrawn by retracting the death entry, and the retraction is on the audit trail", async () => {
    const e = await replica("a");
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit(changeStatus("p1", "deceased"));
    const death = deathEntry(e);

    await e.record.commit([
      amend(ref, "p1", death.id, {
        retracts: { reason: "Óbito registrado no paciente errado." },
      }),
    ]);

    expect(e.record.select(patientProfile("p1")).get()?.status).toBe("in_treatment");

    // The death entry is struck through, never absent, on the audit trail.
    const trail = e.record.select(patientAudit("p1")).get();
    expect(trail.find((entry) => entry.opId === death.id)?.retracted).toBe(true);
    expect(trail.find((entry) => entry.amends === death.id)?.summary).toBe(
      "Retratação do registro de paciente: Óbito registrado no paciente errado.",
    );
  });

  it('names the field each entry changed, so the screen never says only "a field changed"', async () => {
    const e = await replica("a");

    await e.record.commit(
      createPatient("p1", { name: "Ana", recordNumber: "0001", diagnosis: "LLA" }),
    );

    const trail = e.record.select(patientAudit("p1")).get();
    expect(trail.map((entry) => entry.field).sort()).toEqual(["diagnosis", "name", "recordNumber"]);
  });

  it("marks one commit with one instant, which is what lets the screen fold it", async () => {
    let tick = 0;
    const e = await replica("a", () => ++tick);
    await e.record.commit(createPatient("p1", { name: "Ana", diagnosis: "LLA" }));

    await e.record.commit(updatePatient("p1", { city: "Recife" }));

    const trail = e.record.select(patientAudit("p1")).get();
    const instants = new Set(trail.map((entry) => entry.at));
    expect(trail).toHaveLength(3);
    expect(instants.size).toBe(2);
  });

  it("keeps every operation its own entry, so a divergence stays reachable by id", async () => {
    const e = await replica("a");
    await e.record.commit(createPatient("p1", { name: "Ana", diagnosis: "LLA" }));
    const written = e.record
      .history(ref)
      .get()
      .filter((o) => o.type === "attribute");

    const trail = e.record.select(patientAudit("p1")).get();

    for (const op of written) {
      expect(trail.find((entry) => entry.opId === op.id)).toBeDefined();
    }
  });

  it("leaves a status change without a field, since it is not a registration field", async () => {
    const e = await replica("a");

    await e.record.commit([
      ...createPatient("p1", { name: "Ana" }),
      ...changeStatus("p1", "in_treatment"),
    ]);

    const trail = e.record.select(patientAudit("p1")).get();
    expect(
      trail.find((entry) => entry.summary.includes("Situação clínica"))?.field,
    ).toBeUndefined();
    expect(trail.find((entry) => entry.field === "name")).toBeDefined();
  });

  it("is withdrawn by correcting the death entry, and the correction is on the audit trail", async () => {
    const e = await replica("a");
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit(changeStatus("p1", "deceased"));
    const death = deathEntry(e);

    await e.record.commit([amend(ref, "p1", death.id, { replaces: { value: "completed" } })]);

    expect(e.record.select(patientProfile("p1")).get()?.status).toBe("completed");

    const trail = e.record.select(patientAudit("p1")).get();
    expect(trail.find((entry) => entry.amends === death.id)?.summary).toBe(
      "Correção do registro de paciente",
    );
  });

  it("stands again when the correction that withdrew it is itself retracted", async () => {
    const e = await replica("a");
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit(changeStatus("p1", "deceased"));
    const death = deathEntry(e);
    await e.record.commit([amend(ref, "p1", death.id, { replaces: { value: "completed" } })]);
    const correction = e.record
      .history(ref)
      .get()
      .find((o) => o.type === "amendment" && o.target === death.id);
    if (!correction) throw new Error("expected the correction to be in the trail");

    await e.record.commit([
      amend(ref, "p1", correction.id, { retracts: { reason: "Correção feita por engano." } }),
    ]);

    expect(e.record.select(patientProfile("p1")).get()?.status).toBe("deceased");
    expect(e.record.select(patientAudit("p1")).get()).toHaveLength(4);
  });

  it("retracting withdraws every standing death operation, not only the displayed one", async () => {
    // Two devices record the death without having seen each other — both operations stand.
    const a = await replica("a");
    await a.record.commit(createPatient("p1", { name: "Ana" }));
    const b = await replica("b");
    await b.replication.import(a.replication.export({}));
    await a.record.commit(changeStatus("p1", "deceased"));
    await b.record.commit(changeStatus("p1", "deceased"));
    await a.replication.import(b.replication.export(a.replication.vv()));

    expect(a.record.select(patientProfile("p1")).get()?.status).toBe("deceased");
    const preview = a.record.select(deathRetraction("p1")).get();
    expect(preview.deathOpIds).toHaveLength(2);

    await a.record.commit(retractDeath("p1", "Duplicidade de registro.", preview.deathOpIds));

    expect(a.record.select(patientProfile("p1")).get()?.status).toBe("in_treatment");
  });

  it("returns to whatever reversible situation last stood", async () => {
    const e = await replica("a");
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit(changeStatus("p1", "completed"));
    await e.record.commit(changeStatus("p1", "deceased"));

    const preview = e.record.select(deathRetraction("p1")).get();
    expect(preview.resumesAs).toBe("completed");

    await e.record.commit(retractDeath("p1", "Engano de outra sessão.", preview.deathOpIds));
    expect(e.record.select(patientProfile("p1")).get()?.status).toBe("completed");
  });

  it("returns to the default situation when nothing reversible ever stood", async () => {
    const e = await replica("a");
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit(changeStatus("p1", "deceased"));

    const preview = e.record.select(deathRetraction("p1")).get();
    expect(preview.resumesAs).toBe("in_treatment");

    await e.record.commit(retractDeath("p1", "Registro equivocado.", preview.deathOpIds));
    expect(e.record.select(patientProfile("p1")).get()?.status).toBe("in_treatment");
  });

  it("puts every retraction on the audit trail, each reason readable, the originals struck through", async () => {
    const a = await replica("a");
    await a.record.commit(createPatient("p1", { name: "Ana" }));
    const b = await replica("b");
    await b.replication.import(a.replication.export({}));
    await a.record.commit(changeStatus("p1", "deceased"));
    await b.record.commit(changeStatus("p1", "deceased"));
    await a.replication.import(b.replication.export(a.replication.vv()));

    const preview = a.record.select(deathRetraction("p1")).get();
    await a.record.commit(retractDeath("p1", "Duplicidade de registro.", preview.deathOpIds));

    const trail = a.record.select(patientAudit("p1")).get();
    for (const deathId of preview.deathOpIds) {
      expect(trail.find((entry) => entry.opId === deathId)?.retracted).toBe(true);
      expect(trail.find((entry) => entry.amends === deathId)?.summary).toBe(
        "Retratação do registro de paciente: Duplicidade de registro.",
      );
    }
  });

  it("is not restored by retracting the retraction — retraction is monotonic", async () => {
    const e = await replica("a");
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit(changeStatus("p1", "deceased"));
    const death = deathEntry(e);

    await e.record.commit([amend(ref, "p1", death.id, { retracts: { reason: "Engano." } })]);
    expect(e.record.select(patientProfile("p1")).get()?.status).toBe("in_treatment");

    const retraction = e.record
      .history(ref)
      .get()
      .find((o) => o.type === "amendment" && o.target === death.id);
    if (!retraction) throw new Error("expected the retraction to be in the trail");

    // Unlike retracting a correction (`replaces`), retracting a `retracts` never
    // un-retracts its target: `retractedIds` doesn't check whether the retraction itself stands.
    await e.record.commit([
      amend(ref, "p1", retraction.id, { retracts: { reason: "Retratação feita por engano." } }),
    ]);

    expect(e.record.select(patientProfile("p1")).get()?.status).toBe("in_treatment");
  });
});

describe("sessionList", () => {
  it("derives date, mucositis grade and predominant laser from the session's own events", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit([
      event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" }),
      event({ kind: "assessment", id: "a1" }, "p1", {
        session: "s1",
        instrument: "lesoes",
        fundamental: [],
        other: "",
        mucositisGrade: 2,
        description: "",
      }),
      event({ kind: "application", id: "app1" }, "p1", { session: "s1", laser: "vermelho_660" }),
      event({ kind: "application", id: "app2" }, "p1", { session: "s1", laser: "vermelho_660" }),
      event({ kind: "application", id: "app3" }, "p1", {
        session: "s1",
        laser: "infravermelho_808",
      }),
    ]);

    const [summary] = e.record.select(sessionList("p1")).get();
    expect(summary).toMatchObject({
      id: "s1",
      date: "2026-09-01",
      mucositisGrade: 2,
      predominantLaser: "vermelho_660",
      applicationCount: 3,
    });
  });

  it("omits mucositis grade and predominant laser when no assessment or application was recorded", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit([event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" })]);

    const [summary] = e.record.select(sessionList("p1")).get();
    expect(summary?.mucositisGrade).toBeUndefined();
    expect(summary?.predominantLaser).toBeUndefined();
    expect(summary?.applicationCount).toBe(0);
  });

  it("a retracted session is neither listed nor counted", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit([
      event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" }),
      event({ kind: "session", id: "s2" }, "p1", { date: "2026-09-03" }),
    ]);
    const wrong = e.replication
      .export({})
      .find((op) => op.entity.kind === "session" && op.entity.id === "s1");
    if (!wrong) throw new Error("expected the session event to be in the log");

    await e.record.commit([
      amend({ kind: "session", id: "s1" }, "p1", wrong.id, {
        retracts: { reason: "Sessão registrada no paciente errado." },
      }),
    ]);

    expect(
      e.record
        .select(sessionList("p1"))
        .get()
        .map((s) => s.id),
    ).toEqual(["s2"]);
    expect(e.record.select(patientProfile("p1")).get()?.sessions).toBe(1);
    expect(e.record.select(patientList).get()[0]?.sessions).toBe(1);
    // The operation itself is untouched: retracted is a reading, not a delete.
    expect(e.replication.export({}).some((op) => op.id === wrong.id)).toBe(true);
  });

  it("a session event carrying no date does not break the fold", async () => {
    // A fold must be total over the log it's given — a missing field can't throw.
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit([
      event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" }),
      event({ kind: "session", id: "s2" }, "p1", { practitioner: "Marina" }),
    ]);

    expect(e.record.select(sessionList("p1")).get()).toEqual([
      { id: "s2", date: "", applicationCount: 0 },
      { id: "s1", date: "2026-09-01", applicationCount: 0 },
    ]);
  });

  it("memoizes by id so select() does not leak a slot per render", () => {
    expect(sessionList("p1")).toBe(sessionList("p1"));
  });
});

describe("sessionDetail", () => {
  it("gathers the session header and everything that references it", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit([
      event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01", practitioner: "Ana" }),
      event({ kind: "assessment", id: "a1" }, "p1", {
        session: "s1",
        instrument: "lesoes",
        mucositisGrade: 1,
      }),
      event({ kind: "application", id: "app1" }, "p1", { session: "s1", site: "Palato duro" }),
      event({ kind: "exam", id: "ex1" }, "p1", { session: "s1", baselineDate: "2026-08-01" }),
      event({ kind: "photo", id: "ph1" }, "p1", { session: "s1", contentHash: "hash-a" }),
      // A session recorded on a different patient must never leak in here.
      event({ kind: "session", id: "s2" }, "p2", { date: "2026-09-02" }),
      event({ kind: "application", id: "app2" }, "p2", { session: "s2", site: "Palato mole" }),
    ]);

    const detail = e.record.select(sessionDetail("s1")).get();
    expect(detail?.header.payload).toMatchObject({ date: "2026-09-01", practitioner: "Ana" });
    expect(detail?.assessments).toHaveLength(1);
    expect(detail?.applications).toHaveLength(1);
    expect(detail?.exam?.payload).toMatchObject({ baselineDate: "2026-08-01" });
    expect(detail?.photos).toHaveLength(1);
    expect(detail?.patientId).toBe("p1");
  });

  it("pairs each instrument with the operation that recorded it", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit([
      event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" }),
      event({ kind: "application", id: "app1" }, "p1", { session: "s1", site: "Palato duro" }),
    ]);
    const committed = e.replication.export({});
    const sessionOp = committed.find((op) => op.entity.kind === "session");
    const applicationOp = committed.find((op) => op.entity.kind === "application");

    const detail = e.record.select(sessionDetail("s1")).get();
    expect(detail?.header.opId).toBe(sessionOp?.id);
    expect(detail?.header.entity).toEqual({ kind: "session", id: "s1" });
    expect(detail?.applications[0]?.opId).toBe(applicationOp?.id);
    expect(detail?.applications[0]?.entity).toEqual({ kind: "application", id: "app1" });
    // No id folded into the payload itself, which would leak into the log on the next write.
    expect(detail?.applications[0]?.payload).toEqual({ session: "s1", site: "Palato duro" });
  });

  it("returns undefined for a nonexistent session", async () => {
    const e = await engine();
    expect(e.record.select(sessionDetail("does-not-exist")).get()).toBeUndefined();
  });

  it("has no exam when hematology was never recorded for the session", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit([event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" })]);

    const detail = e.record.select(sessionDetail("s1")).get();
    expect(detail?.exam).toBeUndefined();
  });

  it("memoizes by id so select() does not leak a slot per render", () => {
    expect(sessionDetail("s1")).toBe(sessionDetail("s1"));
  });
});

describe("patientAudit", () => {
  it("includes operations from the patient and from everything in their scope", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit([
      event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" }),
      event({ kind: "assessment", id: "a1" }, "p1", { session: "s1", instrument: "lesoes" }),
    ]);
    const kinds = e.record
      .select(patientAudit("p1"))
      .get()
      .map((entry) => entry.kind)
      .sort();
    expect(kinds).toEqual(["assessment", "patient", "session"]);
  });

  it("marks a retracted operation as retracted rather than omitting it", async () => {
    // A retraction that makes the record vanish defeats the trail's purpose.
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit([event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" })]);
    const sessionOp = e.replication.export({}).find((op) => op.entity.kind === "session");
    if (!sessionOp) throw new Error("expected the session event to be in the log");

    await e.record.commit([
      amend({ kind: "session", id: "s1" }, "p1", sessionOp.id, {
        retracts: { reason: "Sessão registrada no paciente errado." },
      }),
    ]);

    const entries = e.record.select(patientAudit("p1")).get();
    expect(entries).toHaveLength(3);
    const original = entries.find((entry) => entry.opId === sessionOp.id);
    expect(original?.retracted).toBe(true);
  });

  it("links an amendment to the operation it amends", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit([event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" })]);
    const sessionOp = e.replication.export({}).find((op) => op.entity.kind === "session");
    if (!sessionOp) throw new Error("expected the session event to be in the log");

    await e.record.commit([
      amend({ kind: "session", id: "s1" }, "p1", sessionOp.id, {
        replaces: { date: "2026-09-02" },
      }),
    ]);

    const amendment = e.record
      .select(patientAudit("p1"))
      .get()
      .find((entry) => entry.type === "amendment");
    expect(amendment?.amends).toBe(sessionOp.id);
  });

  it("orders by display timestamp, newest first, with a deterministic tiebreak", async () => {
    let currentAt = 0;
    const e = await createEngine({
      store: memoryStore(),
      schema: schemaOncoLight,
      actor: "ana" as never,
      replica: "a" as never,
      now: () => currentAt,
    });
    await e.record.commit(createPatient("p1", { name: "Ana" }));

    currentAt = 3_000;
    await e.record.commit([event({ kind: "session", id: "s-newest" }, "p1", { date: "x" })]);

    currentAt = 1_000;
    await e.record.commit([event({ kind: "session", id: "s-oldest" }, "p1", { date: "x" })]);

    currentAt = 2_000;
    await e.record.commit([
      event({ kind: "session", id: "s-tie-1" }, "p1", { date: "x" }),
      event({ kind: "session", id: "s-tie-2" }, "p1", { date: "x" }),
    ]);

    const tiedIds = e.replication
      .export({})
      .filter((op) => op.at === 2_000)
      .map((op) => op.id)
      .sort((a, b) => (a < b ? 1 : -1));

    const entries = e.record.select(patientAudit("p1")).get();
    expect(entries.map((entry) => entry.at)).toEqual([3_000, 2_000, 2_000, 1_000, 0]);
    expect(entries.filter((entry) => entry.at === 2_000).map((entry) => entry.opId)).toEqual(
      tiedIds,
    );
  });

  it("does not include operations from another patient's scope", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit(createPatient("p2", { name: "Lucas" }));
    await e.record.commit([event({ kind: "session", id: "s2" }, "p2", { date: "2026-09-01" })]);

    const entries = e.record.select(patientAudit("p1")).get();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.kind).toBe("patient");
  });

  it("memoizes by id so select() does not leak a slot per render", () => {
    expect(patientAudit("p1")).toBe(patientAudit("p1"));
  });
});

describe("actorNames", () => {
  it("resolves an author id to the name recorded in the log", async () => {
    const e = await engineWith([...registerActor("actor-1", "Ana"), ...createPatient("p1", {})]);

    expect(e.project(actorNames()).get("actor-1")).toBe("Ana");
  });

  // "ana" is this fixture's real committer, present in the log as an op's author —
  // unlike an id that appears nowhere, so a fold keying on authorship would leak it.
  it("falls back to the id when the actor was never registered", async () => {
    const e = await engineWith(registerActor("actor-1", "Ana"));

    expect(e.project(actorNames()).get("ana")).toBeUndefined();
  });

  it("does not leak into a patient's audit trail — an actor op carries no patient scope", async () => {
    const e = await engineWith([
      ...registerActor("actor-1", "Ana"),
      ...createPatient("p1", { name: "Lucas" }),
    ]);

    const kinds = e.project(patientAudit("p1")).map((entry) => entry.kind);
    expect(kinds).not.toContain("actor");
  });
});

// A fold reads only the operation SET — array order isn't part of it.
function permutationsOf(ops: readonly Op[]): readonly (readonly Op[])[] {
  return [
    [...ops].reverse(),
    [...ops.slice(1), ...ops.slice(0, 1)],
    [...ops].sort((a, b) => (a.id < b.id ? 1 : -1)),
  ];
}

function foldsTheSameInAnyOrder<T>(projection: Projection<T>, ops: readonly Op[]): void {
  const expected = projection.fold(ops, schemaOncoLight);
  for (const permuted of permutationsOf(ops)) {
    expect(projection.fold(permuted, schemaOncoLight)).toEqual(expected);
  }
}

describe("folds over the operation set", () => {
  async function logWithEveryOrderingHazard() {
    const e = await engine();
    // One shared prontuário across three records, and a decision naming the larger
    // id as survivor, so the duplicate and identity folds both have work to do.
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz", recordNumber: "0001" }));
    await e.record.commit(createPatient("p2", { name: "Ana Beatriz", recordNumber: "0001" }));
    await e.record.commit(createPatient("p3", { name: "Ana Beatriz", recordNumber: "0001" }));
    await e.record.commit(decideSamePatient("p3", "p2"));
    await e.record.commit([
      event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-03" }),
      event({ kind: "session", id: "s2" }, "p1", { date: "2026-09-01" }),
      event({ kind: "assessment", id: "a1" }, "p1", {
        session: "s1",
        instrument: "lesoes",
        fundamental: [],
        other: "",
        mucositisGrade: 2,
        description: "",
      }),
      event({ kind: "assessment", id: "a2" }, "p1", {
        session: "s1",
        instrument: "sinais_gerais",
        signs: {},
      }),
      event({ kind: "application", id: "app1" }, "p1", {
        session: "s1",
        site: "Palato duro",
        laser: "infravermelho_808",
      }),
      event({ kind: "application", id: "app2" }, "p1", {
        session: "s1",
        site: "Palato mole",
        laser: "vermelho_660",
      }),
      event({ kind: "photo", id: "f1" }, "p1", { session: "s1", moment: "antes" }),
      event({ kind: "photo", id: "f2" }, "p1", { session: "s1", moment: "depois" }),
    ]);
    return e;
  }

  it("every projection folds to the same value whatever order the operations are in", async () => {
    const e = await logWithEveryOrderingHazard();
    const ops = e.replication.export({});

    foldsTheSameInAnyOrder(patientList, ops);
    foldsTheSameInAnyOrder(patientProfile("p1"), ops);
    foldsTheSameInAnyOrder(sessionList("p1"), ops);
    foldsTheSameInAnyOrder(sessionDetail("s1"), ops);
    foldsTheSameInAnyOrder(patientAudit("p1"), ops);
    foldsTheSameInAnyOrder(divergenceReview, ops);
    foldsTheSameInAnyOrder(duplicateCandidates, ops);
    foldsTheSameInAnyOrder(patientIdentities, ops);
  });

  it("reads the hazardous log as one surviving record and the pairs still open", async () => {
    const e = await logWithEveryOrderingHazard();
    expect(
      e.record
        .select(patientList)
        .get()
        .map((p) => p.id),
    ).toEqual(["p1", "p2"]);
    expect([...e.record.select(patientIdentities).get()]).toEqual([["p3", "p2"]]);
    expect(
      e.record
        .select(duplicateCandidates)
        .get()
        .map((c) => c.key),
    ).toEqual(["patient/p1|patient/p2", "patient/p1|patient/p3"]);
  });

  it("sorts sessions by clinical date and settles a laser tie the same way every time", async () => {
    const e = await logWithEveryOrderingHazard();
    expect(e.record.select(sessionList("p1")).get()).toEqual([
      { id: "s2", date: "2026-09-01", applicationCount: 0 },
      {
        id: "s1",
        date: "2026-09-03",
        mucositisGrade: 2,
        predominantLaser: "vermelho_660",
        applicationCount: 2,
      },
    ]);
  });
});

describe("divergenceReview", () => {
  function engineAs(actor: string, replica: string, now = () => 1_000) {
    return createEngine({
      store: memoryStore(),
      schema: schemaOncoLight,
      actor: actor as never,
      replica: replica as never,
      now,
    });
  }

  it("turns a concurrent field write into a row with both candidates, marking the displayed one", async () => {
    const a = await engineAs("ana", "aparelho-1", () => 1_000);
    await a.record.commit(createPatient("p1", { name: "Ana", diagnosis: "LLA" }));
    const b = await engineAs("bruna", "aparelho-2", () => 2_000);
    // Omits `name`: writing it too would concurrently diverge it as well, since equal
    // values on separate replicas are still two distinct, unrelated operations.
    await b.record.commit(createPatient("p1", { diagnosis: "LMA" }));

    await a.replication.import(b.replication.export({}));

    const rows = a.record.select(divergenceReview).get();
    expect(rows).toHaveLength(1);
    const [row] = rows;
    if (row?.kind !== "value") throw new Error("expected a value row");
    expect(row).toMatchObject({ field: "diagnosis", patientName: "Ana" });
    expect(row.candidates.map((c) => c.value).sort()).toEqual(["LLA", "LMA"]);
    expect(row.candidates.filter((c) => c.displayed)).toHaveLength(1);

    // Cross-checked against `resolveAttribute`'s own winner, not asserted independently
    // (a divergence's `ops` array lists both ids, so merely containing one proves nothing).
    const resolution = resolutionsOf(a.replication.export({}), row.entity, schemaOncoLight).get(
      "diagnosis",
    );
    if (!resolution || "unresolved" in resolution) throw new Error("expected a resolution");
    const displayed = row.candidates.find((c) => c.displayed);
    expect(displayed?.opId).toBe(resolution.winner);
    expect(row.candidates.find((c) => !c.displayed)?.opId).not.toBe(resolution.winner);
  });

  it("carries the actor, the device, and the write's own timestamp per candidate", async () => {
    const a = await engineAs("ana", "aparelho-1", () => 1_000);
    await a.record.commit(createPatient("p1", { name: "Ana", diagnosis: "LLA" }));
    const b = await engineAs("bruna", "aparelho-2", () => 2_000);
    // Omits `name`: writing it too would concurrently diverge it as well, since equal
    // values on separate replicas are still two distinct, unrelated operations.
    await b.record.commit(createPatient("p1", { diagnosis: "LMA" }));

    await a.replication.import(b.replication.export({}));

    const [row] = a.record.select(divergenceReview).get();
    if (row?.kind !== "value") throw new Error("expected a value row");
    expect(row.candidates.find((c) => c.value === "LLA")).toMatchObject({
      actor: "ana",
      replica: "aparelho-1",
      at: 1_000,
    });
    expect(row.candidates.find((c) => c.value === "LMA")).toMatchObject({
      actor: "bruna",
      replica: "aparelho-2",
      at: 2_000,
    });
  });

  it("reports a concurrent correction read-only: no candidate displayed, each summarized", async () => {
    const a = await engineAs("ana", "aparelho-1");
    await a.record.commit([event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" })]);
    await a.record.commit(createPatient("p1", { name: "Ana" }));
    const original = a.replication.export({}).find((op) => op.entity.kind === "session");
    if (!original) throw new Error("expected the session event to be in the log");

    const b = await engineAs("bruna", "aparelho-2");
    await b.replication.import([original]);

    await a.record.commit([
      amend({ kind: "session", id: "s1" }, "p1", original.id, {
        replaces: { date: "2026-09-02" },
      }),
    ]);
    await b.record.commit([
      amend({ kind: "session", id: "s1" }, "p1", original.id, {
        replaces: { date: "2026-09-03" },
      }),
    ]);
    await a.replication.import(b.replication.export(a.replication.vv()));

    const rows = a.record.select(divergenceReview).get();
    expect(rows).toHaveLength(1);
    const [row] = rows;
    if (row?.kind !== "correction") throw new Error("expected a correction row");
    expect(row.patientName).toBe("Ana");
    expect(row.candidates).toHaveLength(2);
    expect(row.candidates.every((c) => !c.displayed)).toBe(true);
    expect(row.candidates.every((c) => c.value === "Correção do registro de sessão")).toBe(true);

    // The raw pre-correction payload and each candidate's raw replacement must be
    // individually available, not collapsed into the same boilerplate label — that
    // opacity is the bug being fixed. The UI diffs `payload`, not `value`.
    expect(row.original.value).toEqual({ date: "2026-09-01" });
    expect(
      row.candidates.map((c) => (c.payload as { replaces: { date: string } }).replaces.date).sort(),
    ).toEqual(["2026-09-02", "2026-09-03"]);
    expect(row.candidates.every((c) => "replaces" in c.payload)).toBe(true);
  });

  it("never lists a status divergence: the record already stands, nothing to review", async () => {
    const a = await engineAs("ana", "aparelho-1");
    await a.record.commit(createPatient("p1", { name: "Ana" }));
    await a.record.commit(updatePatient("p1", { status: "completed" }));
    const b = await engineAs("bruna", "aparelho-2");
    await b.record.commit(updatePatient("p1", { status: "in_treatment" }));
    await a.replication.import(b.replication.export({}));

    expect(a.record.select(divergenceReview).get()).toEqual([]);
  });

  it("reports nothing once the field write history is purely sequential", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit(updatePatient("p1", { name: "Ana Beatriz" }));
    expect(e.record.select(divergenceReview).get()).toEqual([]);
  });

  it("folds to the same rows whatever order the operations are replayed in", async () => {
    // Three-way, not two: with only one candidate on each side of the winner, a
    // single-element `concurrent` array can't reveal an ordering bug either way.
    const a = await engineAs("ana", "aparelho-1", () => 1_000);
    await a.record.commit(createPatient("p1", { name: "Ana", diagnosis: "LLA" }));
    const b = await engineAs("bruna", "aparelho-2", () => 2_000);
    await b.record.commit(createPatient("p1", { diagnosis: "LMA" }));
    const c = await engineAs("carla", "aparelho-3", () => 3_000);
    await c.record.commit(createPatient("p1", { diagnosis: "LMC" }));

    await a.replication.import(b.replication.export({}));
    await a.replication.import(c.replication.export({}));

    foldsTheSameInAnyOrder(divergenceReview, a.replication.export({}));
  });
});

describe("ageAt", () => {
  it("computes full years", () => {
    expect(ageAt("2018-03-15", new Date("2026-09-01"))).toBe(8);
  });

  it("does not count a birthday that has not arrived yet", () => {
    expect(ageAt("2018-12-25", new Date("2026-09-01"))).toBe(7);
  });

  it("returns undefined without a birth date", () => {
    expect(ageAt("", new Date("2026-09-01"))).toBeUndefined();
  });
});

describe("oagTotal", () => {
  function scoresWith(
    answered: Partial<Record<string, 1 | 2 | 3>>,
  ): Record<string, Answered<1 | 2 | 3>> {
    return Object.fromEntries(OAG_CATEGORIES.map((c) => [c.key, answered[c.key] ?? UNANSWERED]));
  }

  it("the total is absent while no category has been answered", () => {
    expect(oagTotal(scoresWith({}))).toBeUndefined();
  });

  it("the total is the sum of answered categories once all are answered", () => {
    const allOnes = Object.fromEntries(OAG_CATEGORIES.map((c) => [c.key, 1 as const]));
    expect(oagTotal(scoresWith(allOnes))).toBe(8);
  });

  it("the total never reads 0", () => {
    expect(oagTotal({})).not.toBe(0);
    expect(oagTotal({})).toBeUndefined();
  });

  it("a partially answered OAG shows no total", () => {
    const sixOfEight = Object.fromEntries(
      OAG_CATEGORIES.slice(0, 6).map((c) => [c.key, 2 as const]),
    );
    expect(oagTotal(scoresWith(sixOfEight))).toBeUndefined();
  });
});

describe("recentSessions", () => {
  it("gathers sessions from every patient, newest clinical date first", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit(createPatient("p2", { name: "Lucas" }));
    await e.record.commit([
      event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" }),
      event({ kind: "session", id: "s2" }, "p2", { date: "2026-09-05" }),
      event({ kind: "session", id: "s3" }, "p1", { date: "2026-09-03" }),
    ]);
    expect(
      e.record
        .select(recentSessions)
        .get()
        .map((s) => s.id),
    ).toEqual(["s2", "s3", "s1"]);
  });

  it("carries the patient each session belongs to, named and diagnosed", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana", diagnosis: "Linfoma de Hodgkin" }));
    await e.record.commit([event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" })]);
    expect(e.record.select(recentSessions).get()[0]).toEqual({
      id: "s1",
      patientId: "p1",
      patientName: "Ana",
      diagnosis: "Linfoma de Hodgkin",
      date: "2026-09-01",
    });
  });

  it("omits a retracted session, like every other clinical projection", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit([event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" })]);
    const recorded = e.replication.export({}).find((o) => o.entity.id === "s1");
    await e.record.commit([
      amend({ kind: "session", id: "s1" }, "p1", recorded?.id as never, {
        retracts: { reason: "Sessão registrada no paciente errado." },
      }),
    ]);
    expect(e.record.select(recentSessions).get()).toEqual([]);
  });

  it("breaks a same-date tie deterministically, not by operation order", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit([
      event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" }),
      event({ kind: "session", id: "s2" }, "p1", { date: "2026-09-01" }),
    ]);
    const forward = e.record
      .select(recentSessions)
      .get()
      .map((s) => s.id);
    const exported = e.replication.export({});

    const other = await createEngine({
      store: memoryStore([...exported].reverse()),
      schema: schemaOncoLight,
      actor: "b" as never,
      replica: "b" as never,
      now: () => 2_000,
    });
    expect(
      other.record
        .select(recentSessions)
        .get()
        .map((s) => s.id),
    ).toEqual(forward);
  });
});

describe("duplicateCandidates", () => {
  function engineAs(actor: string, replica: string) {
    return createEngine({
      store: memoryStore(),
      schema: schemaOncoLight,
      actor: actor as never,
      replica: replica as never,
      now: () => 1_000,
    });
  }

  // Two engines that never saw each other's decision about the same pair.
  async function concurrentVerdicts(onA: readonly OpDraft[], onB: readonly OpDraft[]) {
    const a = await engineAs("ana", "aparelho-1");
    await a.record.commit([
      ...createPatient("p1", { name: "Ana", recordNumber: "0001" }),
      ...createPatient("p2", { name: "Ana M.", recordNumber: "0001" }),
    ]);
    const b = await engineAs("bruna", "aparelho-2");
    await b.replication.import(a.replication.export({}));
    await a.record.commit(onA);
    await b.record.commit(onB);
    await a.replication.import(b.replication.export(a.replication.vv()));
    return a;
  }

  it("pairs two records that share the schema's candidate key", async () => {
    const { project } = await engineWith([
      ...createPatient("p1", { name: "Ana", recordNumber: "0001", city: "Recife" }),
      ...createPatient("p2", { name: "Ana M.", recordNumber: "0001", city: "Olinda" }),
    ]);
    expect(project(duplicateCandidates)).toEqual([
      {
        key: "patient/p1|patient/p2",
        matchedOn: "recordNumber",
        matchedValue: "0001",
        disputed: false,
        records: [
          expect.objectContaining({ id: "p1", name: "Ana", city: "Recife" }),
          expect.objectContaining({ id: "p2", name: "Ana M.", city: "Olinda" }),
        ],
      },
    ]);
  });

  it("leaves two records with different candidate keys alone", async () => {
    const { project } = await engineWith([
      ...createPatient("p1", { name: "Ana", recordNumber: "0001" }),
      ...createPatient("p2", { name: "Ana", recordNumber: "0002" }),
    ]);
    expect(project(duplicateCandidates)).toEqual([]);
  });

  it("pairs a candidate key that differs only by case and spacing, showing what was typed", async () => {
    const { project } = await engineWith([
      ...createPatient("p1", { name: "Ana", recordNumber: "AB-0001" }),
      ...createPatient("p2", { name: "Ana M.", recordNumber: " ab-0001 " }),
    ]);
    expect(project(duplicateCandidates)).toEqual([
      expect.objectContaining({ matchedOn: "recordNumber", matchedValue: "AB-0001" }),
    ]);
  });

  // The declared keys are data, so a deployment may name more than one, and a key
  // whose values are typed by hand is where accents start to matter.
  describe("over a schema declaring two candidate keys", () => {
    const twoKeys: Schema = {
      entities: {
        ...schemaOncoLight.entities,
        patient: {
          ...schemaOncoLight.entities.patient,
          identity: { candidateKeys: ["recordNumber", "name"] },
        },
      },
    } as Schema;

    async function project<T>(p: Projection<T>, drafts: readonly OpDraft[]): Promise<T> {
      const e = await createEngine({
        store: memoryStore(),
        schema: twoKeys,
        actor: "ana" as never,
        replica: "a" as never,
        now: () => 1_000,
      });
      await e.record.commit(drafts);
      return e.record.select(p).get();
    }

    it("pairs a name that differs only by its accents", async () => {
      expect(
        await project(duplicateCandidates, [
          ...createPatient("p1", { name: "José Conceição", recordNumber: "0001" }),
          ...createPatient("p2", { name: "Jose Conceicao", recordNumber: "0002" }),
        ]),
      ).toEqual([expect.objectContaining({ matchedOn: "name", matchedValue: "José Conceição" })]);
    });

    it("lists a pair matching on both keys once, naming the first key declared", async () => {
      expect(
        await project(duplicateCandidates, [
          ...createPatient("p1", { name: "Ana", recordNumber: "0001" }),
          ...createPatient("p2", { name: "ana", recordNumber: "0001" }),
        ]),
      ).toEqual([expect.objectContaining({ matchedOn: "recordNumber" })]);
    });

    it("still leaves two children who share neither key alone", async () => {
      expect(
        await project(duplicateCandidates, [
          ...createPatient("p1", { name: "Ana", recordNumber: "0001" }),
          ...createPatient("p2", { name: "Lucas", recordNumber: "0002" }),
        ]),
      ).toEqual([]);
    });
  });

  it("pairs nobody with a record whose candidate key was never filled in", async () => {
    const { project } = await engineWith([
      ...createPatient("p1", { name: "Ana" }),
      ...createPatient("p2", { name: "Ana" }),
    ]);
    expect(project(duplicateCandidates)).toEqual([]);
  });

  it("drops a pair a human already judged the same child", async () => {
    const { project } = await engineWith([
      ...createPatient("p1", { name: "Ana", recordNumber: "0001" }),
      ...createPatient("p2", { name: "Ana M.", recordNumber: "0001" }),
      ...decideSamePatient("p1", "p2"),
    ]);
    expect(project(duplicateCandidates)).toEqual([]);
  });

  it("drops a pair a human already judged different children", async () => {
    const { project } = await engineWith([
      ...createPatient("p1", { name: "Ana", recordNumber: "0001" }),
      ...createPatient("p2", { name: "Ana M.", recordNumber: "0001" }),
      ...decideDistinctPatients("p1", "p2"),
    ]);
    expect(project(duplicateCandidates)).toEqual([]);
  });

  it("keeps a pair two people judged differently, flagged as disputed", async () => {
    const e = await concurrentVerdicts(
      decideSamePatient("p1", "p2"),
      decideDistinctPatients("p1", "p2"),
    );
    expect(e.record.select(duplicateCandidates).get()).toMatchObject([
      { key: "patient/p1|patient/p2", disputed: true },
    ]);
  });

  it("drops a pair two people judged the same, however each named the survivor", async () => {
    const e = await concurrentVerdicts(
      decideSamePatient("p1", "p2"),
      decideSamePatient("p2", "p1"),
    );
    expect(e.record.select(duplicateCandidates).get()).toEqual([]);
  });

  it("lists every pair among three records sharing one candidate key", async () => {
    const { project } = await engineWith([
      ...createPatient("p1", { name: "Ana", recordNumber: "0001" }),
      ...createPatient("p2", { name: "Ana", recordNumber: "0001" }),
      ...createPatient("p3", { name: "Ana", recordNumber: "0001" }),
    ]);
    expect(project(duplicateCandidates).map((c) => c.key)).toEqual([
      "patient/p1|patient/p2",
      "patient/p1|patient/p3",
      "patient/p2|patient/p3",
    ]);
  });
});

describe("patientIdentities", () => {
  it("maps nothing while no decision has been recorded", async () => {
    const { project } = await engineWith(createPatient("p1", { name: "Ana" }));
    expect([...project(patientIdentities)]).toEqual([]);
  });

  it("maps the absorbed record to the survivor, whichever one was named", async () => {
    const { project } = await engineWith([
      ...createPatient("p1", { name: "Ana" }),
      ...createPatient("p2", { name: "Ana M." }),
      ...decideSamePatient("p2", "p1"),
    ]);
    expect([...project(patientIdentities)]).toEqual([["p2", "p1"]]);
  });

  it("maps a whole chain of records onto one survivor", async () => {
    const { project } = await engineWith([
      ...createPatient("p1", { name: "Ana" }),
      ...createPatient("p2", { name: "Ana M." }),
      ...createPatient("p3", { name: "Ana Maria" }),
      ...decideSamePatient("p3", "p2"),
      ...decideSamePatient("p2", "p1"),
    ]);
    expect([...project(patientIdentities)]).toEqual([
      ["p2", "p1"],
      ["p3", "p1"],
    ]);
  });

  it("maps nothing for records judged different children", async () => {
    const { project } = await engineWith([
      ...createPatient("p1", { name: "Ana" }),
      ...createPatient("p2", { name: "Ana M." }),
      ...decideDistinctPatients("p1", "p2"),
    ]);
    expect([...project(patientIdentities)]).toEqual([]);
  });
});

describe("patientList and an absorbed record", () => {
  it("lists only the survivor once two records are judged the same child", async () => {
    const { project } = await engineWith([
      ...createPatient("p1", { name: "Ana" }),
      ...createPatient("p2", { name: "Ana M." }),
      ...decideSamePatient("p2", "p1"),
    ]);
    expect(project(patientList).map((p) => p.id)).toEqual(["p1"]);
  });

  it("lists both again once a later decision calls them different children", async () => {
    const { project } = await engineWith([
      ...createPatient("p1", { name: "Ana" }),
      ...createPatient("p2", { name: "Ana M." }),
      ...decideSamePatient("p2", "p1"),
      ...decideDistinctPatients("p1", "p2"),
    ]);
    expect(project(patientList).map((p) => p.id)).toEqual(["p1", "p2"]);
  });

  it("keeps listing both while the pair is still only a candidate", async () => {
    const { project } = await engineWith([
      ...createPatient("p1", { name: "Ana", recordNumber: "0001" }),
      ...createPatient("p2", { name: "Ana M.", recordNumber: "0001" }),
    ]);
    expect(project(patientList).map((p) => p.id)).toEqual(["p1", "p2"]);
  });

  it("keeps listing both while two people disagree about whether they are one child", async () => {
    const a = await createEngine({
      store: memoryStore(),
      schema: schemaOncoLight,
      actor: "ana" as never,
      replica: "aparelho-1" as never,
      now: () => 1_000,
    });
    await a.record.commit([
      ...createPatient("p1", { name: "Ana", recordNumber: "0001" }),
      ...createPatient("p2", { name: "Ana M.", recordNumber: "0001" }),
    ]);
    const b = await createEngine({
      store: memoryStore(),
      schema: schemaOncoLight,
      actor: "bruna" as never,
      replica: "aparelho-2" as never,
      now: () => 1_000,
    });
    await b.replication.import(a.replication.export({}));
    await a.record.commit(decideDistinctPatients("p1", "p2"));
    await b.record.commit(decideSamePatient("p2", "p1"));
    await a.replication.import(b.replication.export(a.replication.vv()));

    // Hiding p2 here would settle the disagreement by replica id instead of
    // putting it in front of a person, and a nurse would stop finding the child.
    expect(
      a.record
        .select(patientList)
        .get()
        .map((p) => p.id),
    ).toEqual(["p1", "p2"]);
    expect(a.record.select(duplicateCandidates).get()).toEqual([
      expect.objectContaining({ disputed: true }),
    ]);
  });
});

describe("photoHashes", () => {
  it("names every photograph in the record, whichever patient it belongs to", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit(createPatient("p2", { name: "Bento" }));
    await e.record.commit([
      event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" }),
      event({ kind: "photo", id: "ph1" }, "p1", { session: "s1", contentHash: "hash-a" }),
      event({ kind: "session", id: "s2" }, "p2", { date: "2026-09-02" }),
      event({ kind: "photo", id: "ph2" }, "p2", { session: "s2", contentHash: "hash-b" }),
    ]);

    expect([...e.record.select(photoHashes()).get()].sort()).toEqual(["hash-a", "hash-b"]);
  });

  it("drops a withdrawn photograph, which no device should still be fetching", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit([
      event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" }),
      event({ kind: "photo", id: "ph1" }, "p1", { session: "s1", contentHash: "hash-a" }),
    ]);
    const recorded = e.replication.export({}).find((o) => o.entity.kind === "photo");
    if (!recorded) throw new Error("expected the photo operation");

    await e.record.commit([
      amend(recorded.entity, "p1", recorded.id, { retracts: { reason: "Foto trocada." } }),
    ]);

    expect(e.record.select(photoHashes()).get()).toEqual([]);
  });

  it("names a photograph once, however many operations mention it", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana" }));
    await e.record.commit([
      event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" }),
      event({ kind: "photo", id: "ph1" }, "p1", { session: "s1", contentHash: "hash-a" }),
      event({ kind: "photo", id: "ph2" }, "p1", { session: "s1", contentHash: "hash-a" }),
    ]);

    expect(e.record.select(photoHashes()).get()).toEqual(["hash-a"]);
  });
});
