import { amend, createEngine, memoryStore, type Op } from "@multi-class-crdt/engine";
import { describe, expect, it } from "vitest";
import { LASER_SITES } from "./instruments.js";
import {
  amendSession,
  blankApplication,
  blankSessionDraft,
  changeStatus,
  createPatient,
  recordSession,
  retractSession,
  type SessionDraft,
} from "./intents.js";
import {
  patientAudit,
  patientList,
  patientProfile,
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

// Exports the whole log and reimports it into a fresh engine; every projection must fold the same.
function engine(replica: string) {
  return createEngine({
    store: memoryStore(),
    schema: schemaOncoLight,
    actor: "ana" as never,
    replica: replica as never,
  });
}

function filledDraft(): SessionDraft {
  const base = blankSessionDraft();
  return {
    ...base,
    header: { ...base.header, date: "2026-09-01", practitioner: "Marina" },
    oag: { ...base.oag, scores: { ...base.oag.scores, fala: 2 }, notes: "Saliva espessa" },
    lesions: {
      ...base.lesions,
      mucositisGrade: 2 as const,
      description: "Úlcera em mucosa jugal D",
    },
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
    hematology: { ...base.hematology, baselineDate: "2026-08-28" },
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

describe("replication smoke check", () => {
  it("every projection matches after exporting the log and importing it into a fresh engine", async () => {
    const source = engine("aparelho-1");
    const s = await source;

    await s.record.commit(
      createPatient("p1", {
        name: "Ana Beatriz",
        diagnosis: "Leucemia linfoblástica aguda",
        birthDate: "2015-01-01",
        recordNumber: "0001",
      }),
    );
    await s.record.commit(changeStatus("p1", "completed"));
    await s.record.commit(createPatient("p2", { name: "Bento Carvalho" }));

    // First session recorded, then corrected: header replaces, an assessment
    // replaces, one application retracted, one newly filled.
    const draft = filledDraft();
    const recordedDrafts = recordSession("p1", draft);
    await s.record.commit(recordedDrafts);
    const sessionId = recordedDrafts.find((d) => d.entity.kind === "session")?.entity.id;
    if (!sessionId) throw new Error("expected recordSession to emit a session event");

    const recordedDetail = s.record.select(sessionDetail(sessionId)).get();
    if (!recordedDetail) throw new Error("expected the recorded session to resolve");

    const edited: SessionDraft = {
      ...draft,
      header: { ...draft.header, date: "2026-09-02" },
      lesions: { ...draft.lesions, mucositisGrade: 4 as const },
      applications: draft.applications.map((a, i) => {
        if (i === 0) return blankApplication(a.site);
        if (i === 1) {
          return {
            ...a,
            points: 1,
            doseJoules: 2,
            technique: "varredura" as const,
            laser: "infravermelho_808" as const,
          };
        }
        return a;
      }),
    };
    await s.record.commit(amendSession(sessionId, recordedDetail, edited));

    // Second session recorded on the wrong patient, then retracted outright.
    // Carries instruments on purpose: a session with only a header cannot tell a
    // whole-session retraction apart from one that withdraws the header alone.
    const secondDrafts = recordSession("p1", {
      ...blankSessionDraft(),
      header: { ...blankSessionDraft().header, date: "2026-09-05" },
      applications: [{ ...blankApplication("labio"), doseJoules: 2, technique: "varredura" }],
    });
    await s.record.commit(secondDrafts);
    const secondSessionId = secondDrafts.find((d) => d.entity.kind === "session")?.entity.id;
    if (!secondSessionId) throw new Error("expected recordSession to emit a session event");
    const secondDetail = s.record.select(sessionDetail(secondSessionId)).get();
    if (!secondDetail) throw new Error("expected the second session to be projectable");
    expect(secondDetail.applications.length).toBe(1);
    await s.record.commit(retractSession(secondDetail, "Sessão registrada no paciente errado."));

    const ops = s.replication.export({});
    const t = await engine("aparelho-2");
    const result = await t.replication.import(ops);
    expect(result.applied).toBe(ops.length);
    expect(result.duplicates).toBe(0);
    expect(result.gaps).toEqual({});

    expect(t.record.select(patientList).get()).toEqual(s.record.select(patientList).get());
    expect(t.record.select(patientProfile("p1")).get()).toEqual(
      s.record.select(patientProfile("p1")).get(),
    );
    expect(t.record.select(patientProfile("p2")).get()).toEqual(
      s.record.select(patientProfile("p2")).get(),
    );
    expect(t.record.select(sessionList("p1")).get()).toEqual(
      s.record.select(sessionList("p1")).get(),
    );
    expect(t.record.select(sessionDetail(sessionId)).get()).toEqual(
      s.record.select(sessionDetail(sessionId)).get(),
    );
    expect(t.record.select(sessionDetail(secondSessionId)).get()).toEqual(
      s.record.select(sessionDetail(secondSessionId)).get(),
    );
    expect(t.record.select(patientAudit("p1")).get()).toEqual(
      s.record.select(patientAudit("p1")).get(),
    );
    expect(t.record.select(patientAudit("p2")).get()).toEqual(
      s.record.select(patientAudit("p2")).get(),
    );

    const list = t.record.select(patientList).get();
    expect(list.find((p) => p.id === "p1")).toMatchObject({ status: "completed", sessions: 1 });

    const profile = t.record.select(patientProfile("p1")).get();
    expect(profile).toMatchObject({
      name: "Ana Beatriz",
      diagnosis: "Leucemia linfoblástica aguda",
      birthDate: "2015-01-01",
      recordNumber: "0001",
      status: "completed",
      sessions: 1,
    });

    const summaries = t.record.select(sessionList("p1")).get();
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      id: sessionId,
      date: "2026-09-02",
      mucositisGrade: 4,
      predominantLaser: "infravermelho_808",
      applicationCount: 1,
    });

    const detail = t.record.select(sessionDetail(sessionId)).get();
    const lesionsAssessment = detail?.assessments.find(
      (a) => (a.payload as { instrument?: string }).instrument === "lesoes",
    );
    expect(lesionsAssessment?.payload).toMatchObject({ mucositisGrade: 4 });
    expect(detail?.header.payload).toMatchObject({ date: "2026-09-02" });
    expect(detail?.applications.map((a) => a.payload.site)).not.toContain(
      draft.applications[0]?.site,
    );

    const audit = t.record.select(patientAudit("p1")).get();
    // Every operation the retracted session owned, header and instrument alike:
    // withdrawing only the header would hide the session while its application stood.
    for (const op of [secondDetail.header, ...secondDetail.applications]) {
      expect(audit.find((e) => e.opId === op.opId)?.retracted).toBe(true);
      // Retracted, never removed: the operation is still in the target's log.
      expect(t.replication.export({}).some((o) => o.id === op.opId)).toBe(true);
    }
  });

  it("a retracted session converges, and a replica without the session has nothing to retract", async () => {
    const s = await engine("aparelho-1");
    await s.record.commit(createPatient("p1", { name: "Ana Beatriz", recordNumber: "0001" }));

    // Knows the patient, never received the session. Retracting needs the operations
    // named, and only a replica that holds them can name them.
    const t = await engine("aparelho-2");
    await t.replication.import(s.replication.export({}));

    const drafts = recordSession("p1", filledDraft());
    await s.record.commit(drafts);
    const sessionId = drafts.find((d) => d.entity.kind === "session")?.entity.id;
    if (!sessionId) throw new Error("expected recordSession to emit a session event");
    expect(t.record.select(sessionDetail(sessionId)).get()).toBeUndefined();

    const detail = s.record.select(sessionDetail(sessionId)).get();
    if (!detail) throw new Error("expected the recorded session to resolve");
    const owned = [
      detail.header,
      ...detail.assessments,
      ...detail.applications,
      ...(detail.exam ? [detail.exam] : []),
      ...detail.photos,
    ];
    await s.record.commit(retractSession(detail, "Sessão registrada no paciente errado."));

    const result = await t.replication.import(s.replication.export({}));
    expect(result.gaps).toEqual({});

    expect(t.record.select(sessionDetail(sessionId)).get()).toBeUndefined();
    expect(t.record.select(sessionList("p1")).get()).toEqual(
      s.record.select(sessionList("p1")).get(),
    );
    expect(t.record.select(patientAudit("p1")).get()).toEqual(
      s.record.select(patientAudit("p1")).get(),
    );

    // Nothing was deleted on the way: every withdrawn operation arrived, marked.
    const audit = t.record.select(patientAudit("p1")).get();
    for (const op of owned) {
      expect(audit.find((entry) => entry.opId === op.opId)?.retracted).toBe(true);
      expect(audit.find((entry) => entry.amends === op.opId)?.summary).toContain(
        "Sessão registrada no paciente errado.",
      );
    }
  });

  // Same operations, permuted — replication promises no arrival order.
  it("every projection still matches when the operations arrive in a different order", async () => {
    const s = await engine("aparelho-1");

    await s.record.commit(createPatient("p1", { name: "Ana Beatriz", recordNumber: "0001" }));
    await s.record.commit(changeStatus("p1", "in_treatment"));

    const base = blankSessionDraft();
    const tied: SessionDraft = {
      ...base,
      header: { ...base.header, date: "2026-09-04", practitioner: "Marina" },
      lesions: { ...base.lesions, mucositisGrade: 1 as const },
      applications: seededApplications().map((a, i) => {
        if (i === 0) {
          return {
            ...a,
            points: 2,
            doseJoules: 4,
            technique: "continuo" as const,
            laser: "infravermelho_808" as const,
          };
        }
        if (i === 1) {
          return {
            ...a,
            points: 2,
            doseJoules: 4,
            technique: "continuo" as const,
            laser: "vermelho_660" as const,
          };
        }
        return a;
      }),
    };
    const tiedDrafts = recordSession("p1", tied);
    await s.record.commit(tiedDrafts);
    const tiedId = tiedDrafts.find((d) => d.entity.kind === "session")?.entity.id;
    if (!tiedId) throw new Error("expected recordSession to emit a session event");

    // Recorded second but dated earlier — recorded order and clinical order disagree.
    const earlierDrafts = recordSession("p1", {
      ...base,
      header: { ...base.header, date: "2026-09-01", practitioner: "Marina" },
    });
    await s.record.commit(earlierDrafts);
    const earlierId = earlierDrafts.find((d) => d.entity.kind === "session")?.entity.id;
    if (!earlierId) throw new Error("expected recordSession to emit a session event");

    const ops = s.replication.export({});
    const permutations: readonly (readonly Op[])[] = [
      [...ops].reverse(),
      [...ops.slice(1), ...ops.slice(0, 1)],
      [...ops].sort((a, b) => (a.id < b.id ? -1 : 1)),
    ];

    for (const permuted of permutations) {
      const t = await engine("aparelho-2");
      const result = await t.replication.import(permuted);
      expect(result.applied).toBe(ops.length);
      expect(result.duplicates).toBe(0);
      expect(result.gaps).toEqual({});

      expect(t.record.select(patientList).get()).toEqual(s.record.select(patientList).get());
      expect(t.record.select(patientProfile("p1")).get()).toEqual(
        s.record.select(patientProfile("p1")).get(),
      );
      expect(t.record.select(sessionList("p1")).get()).toEqual(
        s.record.select(sessionList("p1")).get(),
      );
      expect(t.record.select(sessionDetail(tiedId)).get()).toEqual(
        s.record.select(sessionDetail(tiedId)).get(),
      );
      expect(t.record.select(sessionDetail(earlierId)).get()).toEqual(
        s.record.select(sessionDetail(earlierId)).get(),
      );
      expect(t.record.select(patientAudit("p1")).get()).toEqual(
        s.record.select(patientAudit("p1")).get(),
      );
    }

    expect(s.record.select(sessionList("p1")).get()).toEqual([
      { id: earlierId, date: "2026-09-01", applicationCount: 0 },
      {
        id: tiedId,
        date: "2026-09-04",
        mucositisGrade: 1,
        predominantLaser: "vermelho_660",
        applicationCount: 2,
      },
    ]);
  });
});
