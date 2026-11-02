import {
  type AmendmentDraft,
  createEngine,
  type EventDraft,
  memoryStore,
  newOpId,
  type OpDraft,
  type OpId,
  type Projection,
  WORKSPACE,
} from "@multi-class-crdt/engine";
import { describe, expect, it } from "vitest";
import { type GeneralSignsPayload, UNANSWERED } from "./entities.js";
import { LASER_SITES } from "./instruments.js";
import {
  amendSession,
  blankApplication,
  blankSessionDraft,
  createPatient,
  distributeKey,
  draftFromSession,
  recordErasure,
  recordSession,
  retractDeath,
  retractSession,
  type SessionDraft,
} from "./intents.js";
import {
  patientAudit,
  patientList,
  patientScopeOpIds,
  type Recorded,
  type SessionDetail,
  sessionDetail,
  sessionList,
} from "./projections.js";
import { schemaOncoLight } from "./schema.js";

/**
 * The sites a session opens with in these tests. The form now adds sites on
 * demand, so a draft starts empty; these cases still need several sites with
 * only some of them filled, which is what a person produces by adding a site
 * and then leaving it blank.
 */
function seededApplications() {
  return LASER_SITES.map(blankApplication);
}

function eventsOfKind(ops: readonly OpDraft[], kind: string): EventDraft[] {
  return ops.filter((o): o is EventDraft => o.type === "event" && o.entity.kind === kind);
}

/** Whole-log projection: the ids of committed operations on one entity kind, whatever their scope. */
function opIdsOfKind(kind: string): Projection<readonly OpId[]> {
  return {
    name: `opIdsOfKind(${kind})`,
    fold: (ops) => ops.filter((o) => o.entity.kind === kind).map((o) => o.id),
  };
}

// Commits drafts into a fresh engine and exposes a synchronous `project` —
// tests read projections without juggling `record.select(...).get()`.
async function engineWith(drafts: readonly OpDraft[]) {
  const e = await createEngine({
    store: memoryStore(),
    schema: schemaOncoLight,
    actor: "ana" as never,
    replica: "a" as never,
    now: () => 1_000,
  });
  await e.record.commit(drafts);
  return { project: <T>(p: Projection<T>) => e.record.select(p).get() };
}

describe("recordSession", () => {
  it("emits one event per filled instrument, never one document", () => {
    const base = blankSessionDraft();
    const draft: SessionDraft = {
      ...base,
      oag: { ...base.oag, scores: { ...base.oag.scores, fala: 1 } },
      applications: seededApplications().map((a, i) =>
        i === 0 || i === 3
          ? {
              ...a,
              points: 4,
              doseJoules: 2,
              technique: "continuo" as const,
              laser: "vermelho_660" as const,
            }
          : a,
      ),
    };

    const ops = recordSession("p1", draft);

    expect(ops).toHaveLength(4);
    expect(ops.every((o) => o.type === "event")).toBe(true);
    expect(eventsOfKind(ops, "session")).toHaveLength(1);
    expect(eventsOfKind(ops, "assessment")).toHaveLength(1);
    expect(eventsOfKind(ops, "application")).toHaveLength(2);

    // Every event is scoped to the patient and carries the session it belongs to.
    const events = eventsOfKind(ops, "session")
      .concat(eventsOfKind(ops, "assessment"))
      .concat(eventsOfKind(ops, "application"));
    const sessionId = eventsOfKind(ops, "session")[0]?.entity.id;
    for (const e of events) expect(e.scope).toBe("p1");
    for (const e of eventsOfKind(ops, "assessment").concat(eventsOfKind(ops, "application"))) {
      expect(e.payload).toMatchObject({ session: sessionId });
    }
  });

  it("an untouched instrument emits no event at all", () => {
    const ops = recordSession("p1", blankSessionDraft());

    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ type: "event", scope: "p1", entity: { kind: "session" } });
  });

  it("an opened but unanswered instrument emits no event", () => {
    const base = blankSessionDraft();
    const draft: SessionDraft = {
      ...base,
      applications: seededApplications().map((a, i) =>
        i === 0
          ? {
              ...a,
              points: 2,
              doseJoules: 1,
              technique: "varredura" as const,
              laser: "infravermelho_808" as const,
            }
          : a,
      ),
    };

    const ops = recordSession("p1", draft);

    expect(eventsOfKind(ops, "assessment")).toHaveLength(0);
    expect(ops).toHaveLength(2);
  });

  it("a filled general sign emits an assessment event", () => {
    const base = blankSessionDraft();
    const draft: SessionDraft = {
      ...base,
      generalSigns: {
        ...base.generalSigns,
        signs: { ...base.generalSigns.signs, pele: { state: "alterado", notes: "" } },
      },
    };

    const ops = recordSession("p1", draft);
    const assessments = eventsOfKind(ops, "assessment");

    expect(assessments).toHaveLength(1);
    expect(assessments[0]?.payload).toMatchObject({
      instrument: "sinais_gerais",
      signs: { pele: { state: "alterado", notes: "" } },
    });
    expect(ops).toHaveLength(2);
  });

  it("a site with no data emits no application", () => {
    const base = blankSessionDraft();
    const draft: SessionDraft = {
      ...base,
      applications: seededApplications().map((a, i) =>
        i === 0 || i === 5
          ? {
              ...a,
              laser: "infravermelho_808" as const,
              technique: "varredura" as const,
              doseJoules: 3,
            }
          : a,
      ),
    };

    const ops = recordSession("p1", draft);
    const applications = eventsOfKind(ops, "application");

    expect(applications).toHaveLength(2);
    expect(ops).toHaveLength(3);
  });

  it("hematology emits an exam only when a value was typed", () => {
    const base = blankSessionDraft();
    const draft: SessionDraft = {
      ...base,
      hematology: {
        ...base.hematology,
        values: { ...base.hematology.values, hematocrito: { baseline: "38", postChemo: "" } },
      },
    };

    const ops = recordSession("p1", draft);
    const exams = eventsOfKind(ops, "exam");

    expect(exams).toHaveLength(1);
    expect(exams[0]?.payload).toMatchObject({
      values: { hematocrito: { baseline: "38", postChemo: "" } },
    });
    expect(ops).toHaveLength(2);
  });

  it("each photo emits its own event carrying the content hash", () => {
    const base = blankSessionDraft();
    const draft: SessionDraft = {
      ...base,
      photos: [
        { moment: "antes", contentHash: "hash-a", width: 100, height: 100, capturedAt: 1 },
        { moment: "depois", contentHash: "hash-b", width: 200, height: 200, capturedAt: 2 },
      ],
    };

    const ops = recordSession("p1", draft);
    const photos = eventsOfKind(ops, "photo");

    expect(photos).toHaveLength(2);
    expect(photos.map((p) => p.payload.contentHash)).toEqual(["hash-a", "hash-b"]);
    // Each photo is its own event, with a distinct entity id.
    expect(new Set(photos.map((p) => p.entity.id)).size).toBe(2);
    expect(ops).toHaveLength(3);
  });
});

describe("draftFromSession", () => {
  // Simulates a replica on a different schema version writing signs this module
  // wouldn't produce itself.
  function detailWithGeneralSigns(signs: Readonly<Record<string, unknown>>): SessionDetail {
    const session = { kind: "session", id: "s1" };
    return {
      id: "s1",
      patientId: "p1",
      header: { opId: newOpId(), entity: session, payload: blankSessionDraft().header },
      assessments: [
        {
          opId: newOpId(),
          entity: { kind: "assessment", id: "a1" },
          payload: { instrument: "sinais_gerais", signs } as unknown as GeneralSignsPayload,
        },
      ],
      applications: [],
      photos: [],
    };
  }

  const PARTIAL_SIGNS = { pele: { state: "alterado", notes: "Palidez leve." } };

  it("fills in a general sign the recorded payload never carried", () => {
    const draft = draftFromSession(detailWithGeneralSigns(PARTIAL_SIGNS));

    expect(draft.generalSigns.signs.pele).toEqual({ state: "alterado", notes: "Palidez leve." });
    // Absent means UNANSWERED, never "normal".
    expect(draft.generalSigns.signs.apetite).toEqual({ state: UNANSWERED, notes: "" });
    expect(draft.generalSigns.signs.disposicao).toEqual({ state: UNANSWERED, notes: "" });
  });

  it("records the filled-in signs as unanswered when the session is saved", () => {
    const draft = draftFromSession(detailWithGeneralSigns(PARTIAL_SIGNS));
    const assessment = eventsOfKind(recordSession("p1", draft), "assessment")[0];

    expect(assessment?.payload).toMatchObject({
      instrument: "sinais_gerais",
      signs: {
        pele: { state: "alterado", notes: "Palidez leve." },
        apetite: { state: UNANSWERED, notes: "" },
        disposicao: { state: UNANSWERED, notes: "" },
      },
    });
  });

  it("keeps a sign this schema version does not name, through to the amendment", () => {
    // An unnamed sign key survives untouched — this module doesn't know what it means.
    const hydration = { state: "normal", notes: "Mucosa hidratada." };
    const detail = detailWithGeneralSigns({ ...PARTIAL_SIGNS, hidratacao: hydration });

    const draft = draftFromSession(detail);
    expect(draft.generalSigns.signs).toMatchObject({
      pele: { state: "alterado", notes: "Palidez leve." },
      apetite: { state: UNANSWERED, notes: "" },
      hidratacao: hydration,
    });

    // Editing one sign must not drop an unrecognized one from the payload.
    const edited: SessionDraft = {
      ...draft,
      generalSigns: {
        ...draft.generalSigns,
        signs: { ...draft.generalSigns.signs, apetite: { state: "normal", notes: "" } },
      },
    };
    const amendments = amendSession("s1", detail, edited).filter(
      (op): op is AmendmentDraft => op.type === "amendment",
    );

    expect(amendments).toHaveLength(1);
    expect(amendments[0]?.payload).toMatchObject({
      replaces: {
        instrument: "sinais_gerais",
        signs: {
          pele: { state: "alterado", notes: "Palidez leve." },
          apetite: { state: "normal", notes: "" },
          hidratacao: hydration,
        },
      },
    });
  });
});

describe("retractDeath", () => {
  it("emits one retraction per standing death operation", () => {
    const ids = ["op1", "op2"] as OpId[];
    const drafts = retractDeath("p1", "Duplicidade de registro.", ids);

    expect(drafts).toHaveLength(2);
    for (const [i, draft] of drafts.entries()) {
      expect(draft).toMatchObject({
        type: "amendment",
        scope: "p1",
        entity: { kind: "patient", id: "p1" },
        target: ids[i],
        payload: { retracts: { reason: "Duplicidade de registro." } },
      });
    }
  });

  it("emits nothing for an empty or blank reason — no reason, no operation", () => {
    const ids = ["op1"] as OpId[];
    expect(retractDeath("p1", "", ids)).toEqual([]);
    expect(retractDeath("p1", "   ", ids)).toEqual([]);
  });

  it("emits nothing when there is no standing death operation to retract", () => {
    expect(retractDeath("p1", "Registro equivocado.", [])).toEqual([]);
  });
});

describe("retractSession", () => {
  const WRONG_PATIENT = "Sessão registrada no paciente errado.";

  // Fills one instrument of every kind a session can own, so a retraction that
  // reached only the header would leave something standing.
  function sessionOfEveryKind(): SessionDraft {
    const base = blankSessionDraft();
    return {
      ...base,
      header: { ...base.header, date: "2026-09-01", practitioner: "Marina" },
      lesions: { ...base.lesions, mucositisGrade: 2 as const, description: "Úlcera em palato" },
      applications: seededApplications().map((a, i) =>
        i === 0
          ? {
              ...a,
              points: 4,
              doseJoules: 2,
              technique: "continuo" as const,
              laser: "vermelho_660" as const,
            }
          : a,
      ),
      hematology: {
        ...base.hematology,
        values: { ...base.hematology.values, hemoglobina: { baseline: "11.5", postChemo: "" } },
      },
      photos: [
        {
          moment: "antes" as const,
          contentHash: "hash-antes",
          width: 100,
          height: 200,
          capturedAt: 1_700_000_000_000,
        },
      ],
    };
  }

  async function recordedSession() {
    const e = await createEngine({
      store: memoryStore(),
      schema: schemaOncoLight,
      actor: "ana" as never,
      replica: "a" as never,
    });
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    const drafts = recordSession("p1", sessionOfEveryKind());
    await e.record.commit(drafts);
    const sessionId = drafts.find((d) => d.entity.kind === "session")?.entity.id;
    if (!sessionId) throw new Error("expected recordSession to emit a session event");
    const detail = e.record.select(sessionDetail(sessionId)).get();
    if (!detail) throw new Error("expected the recorded session to resolve");
    return { e, sessionId, detail };
  }

  function ownedBy(detail: SessionDetail): readonly Recorded<unknown>[] {
    return [
      detail.header,
      ...detail.assessments,
      ...detail.applications,
      ...(detail.exam ? [detail.exam] : []),
      ...detail.photos,
    ];
  }

  it("takes the session out of the patient's list and out of its own detail", async () => {
    const { e, sessionId, detail } = await recordedSession();
    const listed = e.record.select(sessionList("p1")).get();
    expect(listed.map((s) => s.id)).toEqual([sessionId]);

    await e.record.commit(retractSession(detail, WRONG_PATIENT));

    expect(e.record.select(sessionList("p1")).get()).toEqual([]);
    expect(e.record.select(sessionDetail(sessionId)).get()).toBeUndefined();
  });

  it("retracts every operation the session owns, not only its header", async () => {
    const { e, detail } = await recordedSession();
    const owned = ownedBy(detail);
    expect(new Set(owned.map((op) => op.entity.kind))).toEqual(
      new Set(["session", "assessment", "application", "exam", "photo"]),
    );

    await e.record.commit(retractSession(detail, WRONG_PATIENT));

    // Read through the audit, the one projection that keeps a retracted operation
    // visible: every other projection hides it, which is how this bug would look fixed.
    const audit = e.record.select(patientAudit("p1")).get();
    for (const op of owned) {
      expect(audit.find((entry) => entry.opId === op.opId)?.retracted).toBe(true);
    }
  });

  it("puts the reason beside each original operation in the audit trail", async () => {
    const { e, detail } = await recordedSession();
    const owned = ownedBy(detail);

    await e.record.commit(retractSession(detail, WRONG_PATIENT));

    const audit = e.record.select(patientAudit("p1")).get();
    for (const op of owned) {
      expect(audit.find((entry) => entry.amends === op.opId)?.summary).toContain(WRONG_PATIENT);
    }
    expect(audit.find((entry) => entry.amends === detail.header.opId)?.summary).toBe(
      "Retratação do registro de sessão: Sessão registrada no paciente errado.",
    );
  });

  it("emits nothing for an empty or blank reason — no reason, no operation", async () => {
    const { detail } = await recordedSession();

    expect(retractSession(detail, "")).toEqual([]);
    expect(retractSession(detail, "   ")).toEqual([]);
  });
});

describe("distributeKey", () => {
  it("publishes the wrapped content key as one event on the patient's scope", () => {
    const [op] = distributeKey("patient-1", "d3JhcHBlZA==");
    if (!op) throw new Error("expected distributeKey to produce an operation");

    expect(op.type).toBe("event");
    expect(op.entity.kind).toBe("patientKey");
    expect(op.scope).toBe("patient-1");
    if (op.type !== "event") throw new Error("expected an event draft");
    expect(op.payload).toEqual({ wrapped: "d3JhcHBlZA==" });
  });

  it("stays out of the patient list and the audit trail", async () => {
    const ops = [...createPatient("p1", { name: "Teste" }), ...distributeKey("p1", "k")];
    const engine = await engineWith(ops);

    expect(engine.project(patientList)).toHaveLength(1);
    expect(engine.project(patientAudit("p1"))).toHaveLength(1); // the name attribute alone
  });
});

describe("recordErasure", () => {
  it("records the erasure outside the erased patient's scope", () => {
    const [op] = recordErasure("patient-1", "Cadastro criado por engano.");
    if (!op) throw new Error("expected recordErasure to produce an operation");

    expect(op.type).toBe("event");
    expect(op.entity).toEqual({ kind: "erasure", id: "patient-1" });
    // In the patient's scope, the record would be erased by the act it records.
    expect(op.scope).toBe(WORKSPACE);
    if (op.type !== "event") throw new Error("expected an event draft");
    expect(op.payload).toEqual({ reason: "Cadastro criado por engano." });
  });

  it("trims the reason and emits nothing without one", () => {
    const [op] = recordErasure("patient-1", "  Motivo.  ");
    if (op?.type !== "event") throw new Error("expected an event draft");
    expect(op.payload).toEqual({ reason: "Motivo." });

    expect(recordErasure("patient-1", "")).toEqual([]);
    expect(recordErasure("patient-1", "   ")).toEqual([]);
  });

  it("survives the erasure of every operation in the patient's scope", async () => {
    const drafts = [
      ...createPatient("p1", { name: "Teste" }),
      ...distributeKey("p1", "k"),
      ...recordErasure("p1", "Motivo."),
    ];
    const engine = await engineWith(drafts);
    const inPatientScope = engine.project(patientScopeOpIds("p1"));

    // The erasure record is not among the ids the erasure would name.
    expect(inPatientScope).toHaveLength(2);
    const [erasureId] = engine.project(opIdsOfKind("erasure"));
    expect(erasureId).toBeDefined();
    expect(inPatientScope).not.toContain(erasureId);
  });
});

describe("patientScopeOpIds", () => {
  it("names every operation in the scope, the wrapped content key included", async () => {
    const engine = await engineWith([
      ...createPatient("p1", { name: "Teste", recordNumber: "7" }),
      ...distributeKey("p1", "k"),
      ...createPatient("p2", { name: "Outro" }),
    ]);

    const ids = engine.project(patientScopeOpIds("p1"));
    expect(ids).toHaveLength(3);
    // The key travels in the patient's own scope, so erasing the scope takes it.
    expect(ids).toContain(engine.project(opIdsOfKind("patientKey"))[0]);
    // No other patient's operations come along.
    for (const id of engine.project(patientScopeOpIds("p2"))) {
      expect(ids).not.toContain(id);
    }
  });

  it("is empty for a patient with no operations", async () => {
    const engine = await engineWith(createPatient("p1", { name: "Teste" }));

    expect(engine.project(patientScopeOpIds("p2"))).toEqual([]);
  });
});
