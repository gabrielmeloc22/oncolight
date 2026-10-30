import {
  type AmendmentOp,
  createEngine,
  type EventOp,
  event,
  memoryStore,
  type Op,
} from "@multi-class-crdt/engine";
import {
  blankSessionDraft,
  createPatient,
  patientAudit,
  recordSession,
  type SessionDraft,
  schemaOncoLight,
  sessionDetail,
  sessionList,
} from "@multi-class-crdt/schema-oncolight";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";
import { clearDrafts, draftKey, readDraft } from "../../drafts/store.js";
import { EngineTestProvider } from "../../engine-context.js";
import { SessionForm } from "./SessionForm.js";

const engine = (replica = "a") =>
  createEngine({
    store: memoryStore(),
    schema: schemaOncoLight,
    actor: "ana" as never,
    replica: replica as never,
  });

type Engine = Awaited<ReturnType<typeof engine>>;

beforeEach(async () => {
  await clearDrafts();
});

function eventsOfKind(ops: readonly Op[], kind: string): EventOp[] {
  return ops.filter((op): op is EventOp => op.type === "event" && op.entity.kind === kind);
}

function renderNewSession(e: Engine, patientId = "p1") {
  return render(
    <MemoryRouter initialEntries={[`/patients/${patientId}/sessions/new`]}>
      <EngineTestProvider engine={e}>
        <Routes>
          <Route path="/patients/:id/sessions/new" element={<SessionForm />} />
          <Route path="/patients/:id" element={<p>profile</p>} />
        </Routes>
      </EngineTestProvider>
    </MemoryRouter>,
  );
}

function renderEditSession(e: Engine, sessionId: string, patientId = "p1") {
  return render(
    <MemoryRouter initialEntries={[`/patients/${patientId}/sessions/${sessionId}`]}>
      <EngineTestProvider engine={e}>
        <Routes>
          <Route path="/patients/:id/sessions/:sessionId" element={<SessionForm />} />
          <Route path="/patients/:id" element={<p>profile</p>} />
        </Routes>
      </EngineTestProvider>
    </MemoryRouter>,
  );
}

async function record(e: Engine, draft: SessionDraft, patientId = "p1"): Promise<string> {
  const drafts = recordSession(patientId, draft);
  await e.record.commit(drafts);
  const session = drafts.find((d) => d.entity.kind === "session");
  if (!session) throw new Error("recordSession emitted no session event");
  return session.entity.id;
}

function amendmentsIn(ops: readonly Op[]): AmendmentOp[] {
  return ops.filter((op): op is AmendmentOp => op.type === "amendment");
}

function filledDraft(): SessionDraft {
  const base = blankSessionDraft();
  return {
    ...base,
    header: {
      ...base.header,
      date: "2026-09-01",
      practitioner: "Marina",
      complaint: "Dor ao engolir",
      indication: "profilaxia",
      acceptability: "regular",
      oralHygiene: "Escovação supervisionada",
      notes: "Sem intercorrências",
    },
    oag: {
      ...base.oag,
      scores: { ...base.oag.scores, fala: 2, saliva: 3 },
      notes: "Saliva espessa",
    },
    chimes: {
      ...base.chimes,
      answers: { ...base.chimes.answers, dorBoca: 3 },
      tookMedication: true,
      medicationForMouthPain: false,
      adultSeesSore: "sim" as const,
    },
    lesions: {
      ...base.lesions,
      fundamental: ["Úlcera"],
      mucositisGrade: 2 as const,
      description: "Úlcera em mucosa jugal D",
    },
    generalSigns: {
      ...base.generalSigns,
      signs: {
        ...base.generalSigns.signs,
        pele: { state: "alterado" as const, notes: "Palidez" },
      },
    },
    applications: base.applications.map((a, i) =>
      i === 0 || i === 4
        ? {
            ...a,
            points: 4,
            doseJoules: 2,
            technique: "continuo" as const,
            laser: "vermelho_660" as const,
            targetLesion: "Úlcera",
          }
        : a,
    ),
    hematology: {
      ...base.hematology,
      baselineDate: "2026-08-28",
      values: { ...base.hematology.values, hemoglobina: { baseline: "11.5", postChemo: "9.8" } },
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

// Simulates a session recorded on device a, delivered to device b after mount.
async function sessionInFlight(): Promise<{
  e: Engine;
  sessionId: string;
  deliver: () => Promise<void>;
}> {
  const source = await engine("a");
  await source.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
  const sessionId = await record(source, draftWithHemoglobin("11.5"));
  const inFlight = source.replication.export({});

  const e = await engine("b");
  await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
  return {
    e,
    sessionId,
    deliver: () =>
      act(async () => {
        await e.replication.import(inFlight);
      }),
  };
}

function draftWithHemoglobin(baseline: string): SessionDraft {
  const base = blankSessionDraft();
  return {
    ...base,
    header: { ...base.header, date: "2026-09-01", practitioner: "Marina" },
    hematology: {
      ...base.hematology,
      values: { ...base.hematology.values, hemoglobina: { baseline, postChemo: "" } },
    },
  };
}

describe("SessionForm", () => {
  it("saving a session with only the header emits a single operation", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    const before = e.replication.export({}).length;

    renderNewSession(e);
    await userEvent.type(screen.getByLabelText("Extensionista"), "Marina");
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));

    const ops = e.replication.export({}).slice(before);
    expect(ops).toHaveLength(1);
    expect(ops[0]?.type).toBe("event");
    expect((ops[0] as { entity: { kind: string } }).entity.kind).toBe("session");
  });

  it("the draft survives an unmount and remount", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));

    const { unmount } = renderNewSession(e);
    await userEvent.type(screen.getByLabelText("Extensionista"), "Marina");
    unmount();
    // The flush on unmount kicks off an async IndexedDB write — give it a tick to land.
    await new Promise((resolve) => setTimeout(resolve, 50));

    renderNewSession(e);
    await waitFor(() => {
      expect((screen.getByLabelText("Extensionista") as HTMLInputElement).value).toBe("Marina");
    });
  });

  it("nothing reaches the log before Salvar is pressed", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    const before = e.replication.export({}).length;

    renderNewSession(e);
    await userEvent.type(screen.getByLabelText("Extensionista"), "Marina");
    await userEvent.type(screen.getByLabelText("Queixa principal"), "Dor ao engolir");

    expect(e.replication.export({})).toHaveLength(before);

    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(e.replication.export({})).toHaveLength(before + 1);
  });

  it("discards the draft after a successful save", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));

    renderNewSession(e);
    await userEvent.type(screen.getByLabelText("Extensionista"), "Marina");
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));

    expect(await readDraft(draftKey("p1"))).toBeUndefined();
  });

  it("hematology emits an exam only when at least one value was typed", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));

    const { unmount } = renderNewSession(e);
    await userEvent.click(screen.getByRole("button", { name: "Hematologia" }));
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
    unmount();

    const opsAfterBlank = e.replication.export({});
    expect(eventsOfKind(opsAfterBlank, "exam")).toHaveLength(0);

    renderNewSession(e);
    await userEvent.click(screen.getByRole("button", { name: "Hematologia" }));
    await userEvent.type(screen.getByLabelText("Hemoglobina (g/dL) (basal)"), "11.5");
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));

    const opsAfterFilled = e.replication.export({}).slice(opsAfterBlank.length);
    expect(eventsOfKind(opsAfterFilled, "exam")).toHaveLength(1);
  });

  it("laboratory values are stored as typed text, not parsed numbers", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    const before = e.replication.export({}).length;

    renderNewSession(e);
    await userEvent.click(screen.getByRole("button", { name: "Hematologia" }));
    await userEvent.type(screen.getByLabelText("Leucócitos totais (/mm³) (basal)"), "< 500");
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));

    const ops = e.replication.export({}).slice(before);
    const [exam] = eventsOfKind(ops, "exam");
    const values = exam?.payload.values as
      | Record<string, { baseline: string; postChemo: string }>
      | undefined;

    expect(values?.leucocitos?.baseline).toBe("< 500");
    expect(values?.leucocitos?.baseline).not.toBe(0);
    expect(values?.leucocitos?.baseline).not.toBeNaN();
  });
});

describe("SessionForm, editing a recorded session", () => {
  it("editing one instrument emits one amendment, not a new session", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    const sessionId = await record(e, draftWithHemoglobin("11.5"));
    const before = e.replication.export({}).length;

    renderEditSession(e, sessionId);
    await userEvent.click(screen.getByRole("button", { name: "Hematologia" }));
    const field = await screen.findByLabelText("Hemoglobina (g/dL) (basal)");
    expect((field as HTMLInputElement).value).toBe("11.5");
    await userEvent.clear(field);
    await userEvent.type(field, "10.2");
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));

    const ops = e.replication.export({}).slice(before);
    expect(ops).toHaveLength(1);
    expect(ops[0]?.type).toBe("amendment");
    expect(eventsOfKind(ops, "session")).toHaveLength(0);
    expect(e.record.select(sessionList("p1")).get()).toHaveLength(1);
  });

  it("an unchanged instrument emits nothing", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    const base = blankSessionDraft();
    const sessionId = await record(e, {
      ...draftWithHemoglobin("11.5"),
      lesions: { ...base.lesions, mucositisGrade: 2, description: "Úlcera em palato" },
    });
    const recorded = e.record.select(sessionDetail(sessionId)).get();
    const examOpId = recorded?.exam?.opId;
    const lesionsOpId = recorded?.assessments[0]?.opId;
    expect(examOpId).toBeDefined();
    expect(lesionsOpId).toBeDefined();
    const before = e.replication.export({}).length;

    renderEditSession(e, sessionId);
    await userEvent.click(screen.getByRole("button", { name: "Hematologia" }));
    const field = await screen.findByLabelText("Hemoglobina (g/dL) (basal)");
    await userEvent.clear(field);
    await userEvent.type(field, "10.2");
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));

    const ops = e.replication.export({}).slice(before);
    expect(ops).toHaveLength(1);
    expect(amendmentsIn(ops).map((a) => a.target)).toEqual([examOpId]);
    expect(ops.some((op) => op.type === "amendment" && op.target === lesionsOpId)).toBe(false);
  });

  it("the projection shows the corrected value", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    const base = blankSessionDraft();
    const sessionId = await record(e, {
      ...base,
      header: { ...base.header, date: "2026-09-01", practitioner: "Marina" },
      lesions: { ...base.lesions, mucositisGrade: 2, description: "Úlcera em palato" },
    });

    renderEditSession(e, sessionId);
    await userEvent.click(screen.getByRole("button", { name: "Descrição das lesões" }));
    await userEvent.selectOptions(await screen.findByLabelText("Grau de mucosite oral (0–4)"), "4");
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));

    const detail = e.record.select(sessionDetail(sessionId)).get();
    expect(detail?.assessments.map((a) => a.payload)).toEqual([
      expect.objectContaining({ instrument: "lesoes", mucositisGrade: 4 }),
    ]);

    const summaries = e.record.select(sessionList("p1")).get();
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({ id: sessionId, mucositisGrade: 4 });
  });

  it("the original operation survives in history, marked as amended", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    const base = blankSessionDraft();
    const sessionId = await record(e, {
      ...base,
      header: { ...base.header, date: "2026-09-01", practitioner: "Marina" },
      lesions: { ...base.lesions, mucositisGrade: 2, description: "Úlcera em palato" },
    });
    const original = e.record.select(sessionDetail(sessionId)).get()?.assessments[0];
    if (!original) throw new Error("expected a recorded lesions assessment");

    renderEditSession(e, sessionId);
    await userEvent.click(screen.getByRole("button", { name: "Descrição das lesões" }));
    await userEvent.selectOptions(await screen.findByLabelText("Grau de mucosite oral (0–4)"), "4");
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));

    const history = e.record.history(original.entity).get();
    const survivor = history.find((op) => op.id === original.opId);
    expect(survivor?.type).toBe("event");
    expect((survivor as EventOp | undefined)?.payload).toMatchObject({ mucositisGrade: 2 });
    expect(survivor?.retracted).toBe(false);

    const amendment = history.find((op) => op.type === "amendment");
    expect(amendment).toBeDefined();
    expect((amendment as AmendmentOp | undefined)?.target).toBe(original.opId);
    expect((amendment as AmendmentOp | undefined)?.payload).toMatchObject({
      replaces: { mucositisGrade: 4 },
    });
  });

  it("reopening a recorded session and saving it unchanged emits nothing", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    const sessionId = await record(e, filledDraft());
    const before = e.replication.export({}).length;

    renderEditSession(e, sessionId);
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));

    expect(e.replication.export({})).toHaveLength(before);
  });

  it("an instrument that was not recorded and is now filled emits a new event", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    const base = blankSessionDraft();
    const sessionId = await record(e, {
      ...base,
      header: { ...base.header, date: "2026-09-01", practitioner: "Marina" },
    });
    const before = e.replication.export({}).length;

    renderEditSession(e, sessionId);
    await userEvent.click(screen.getByRole("button", { name: "Hematologia" }));
    await userEvent.type(await screen.findByLabelText("Hemoglobina (g/dL) (basal)"), "11.5");
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));

    const ops = e.replication.export({}).slice(before);
    expect(ops).toHaveLength(1);
    expect(ops[0]?.type).toBe("event");
    expect(eventsOfKind(ops, "exam")).toHaveLength(1);
    expect(eventsOfKind(ops, "exam")[0]?.payload).toMatchObject({ session: sessionId });
    expect(e.record.select(sessionList("p1")).get()).toHaveLength(1);
  });

  it("clearing a recorded instrument retracts it instead of dropping it", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    const sessionId = await record(e, draftWithHemoglobin("11.5"));
    const examOpId = e.record.select(sessionDetail(sessionId)).get()?.exam?.opId;
    expect(examOpId).toBeDefined();
    const before = e.replication.export({}).length;

    renderEditSession(e, sessionId);
    await userEvent.click(screen.getByRole("button", { name: "Hematologia" }));
    await userEvent.clear(await screen.findByLabelText("Hemoglobina (g/dL) (basal)"));
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));

    const ops = e.replication.export({}).slice(before);
    expect(ops).toHaveLength(1);
    const [retraction] = amendmentsIn(ops);
    expect(retraction?.target).toBe(examOpId);
    expect(retraction?.payload).toMatchObject({ retracts: { reason: expect.any(String) } });

    expect(e.record.select(sessionDetail(sessionId)).get()?.exam).toBeUndefined();
    expect(e.replication.export({}).some((op) => op.id === examOpId)).toBe(true);
  });

  it("removing a recorded photo retracts it instead of deleting the record", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    const base = blankSessionDraft();
    const sessionId = await record(e, {
      ...base,
      header: { ...base.header, date: "2026-09-01", practitioner: "Marina" },
      photos: [
        {
          moment: "antes",
          contentHash: "hash-antes",
          width: 100,
          height: 200,
          capturedAt: 1_700_000_000_000,
        },
      ],
    });
    const photoOpId = e.record.select(sessionDetail(sessionId)).get()?.photos[0]?.opId;
    expect(photoOpId).toBeDefined();
    const before = e.replication.export({}).length;

    renderEditSession(e, sessionId);
    await userEvent.click(screen.getByRole("button", { name: "Fotos" }));
    await userEvent.click(await screen.findByRole("button", { name: "Remover" }));
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));

    const ops = e.replication.export({}).slice(before);
    expect(ops).toHaveLength(1);
    const [retraction] = amendmentsIn(ops);
    expect(retraction?.target).toBe(photoOpId);
    expect(retraction?.payload).toMatchObject({ retracts: { reason: expect.any(String) } });

    expect(e.record.select(sessionDetail(sessionId)).get()?.photos).toHaveLength(0);
    expect(e.replication.export({}).some((op) => op.id === photoOpId)).toBe(true);
  });

  it("an edit route naming a session this replica has never seen offers no form", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    const before = e.replication.export({}).length;

    renderEditSession(e, "sessao-que-nunca-existiu");

    expect(screen.getByText("Sessão não encontrada.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Salvar" })).toBeNull();
    expect(e.replication.export({})).toHaveLength(before);
  });

  it("a session that arrives after mount opens on its recorded values", async () => {
    const { e, sessionId, deliver } = await sessionInFlight();

    renderEditSession(e, sessionId);
    expect(screen.getByText("Sessão não encontrada.")).toBeDefined();

    await deliver();

    await userEvent.click(await screen.findByRole("button", { name: "Hematologia" }));
    const field = await screen.findByLabelText("Hemoglobina (g/dL) (basal)");
    expect((field as HTMLInputElement).value).toBe("11.5");
  });

  it("saving a session that arrived after mount retracts nothing", async () => {
    const { e, sessionId, deliver } = await sessionInFlight();

    renderEditSession(e, sessionId);
    await deliver();
    const before = e.replication.export({}).length;

    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));

    const ops = e.replication.export({}).slice(before);
    expect(amendmentsIn(ops).filter((a) => "retracts" in a.payload)).toHaveLength(0);
    expect(ops).toHaveLength(0);
    expect(e.record.select(sessionDetail(sessionId)).get()?.exam).toBeDefined();
  });

  it("opens a session whose general signs were recorded without every sign", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    const base = blankSessionDraft();
    const sessionId = await record(e, { ...base, header: { ...base.header, date: "2026-09-01" } });

    // Bypasses recordSession — a payload missing a sign can arrive from another replica's schema version.
    await e.record.commit([
      event({ kind: "assessment", id: "sinais-de-outro-aparelho" }, "p1", {
        session: sessionId,
        instrument: "sinais_gerais",
        signs: { pele: { state: "alterado", notes: "Palidez leve." } },
      }),
    ]);

    renderEditSession(e, sessionId);
    await userEvent.click(screen.getByRole("button", { name: "Sinais gerais" }));

    const section = within(await screen.findByRole("region", { name: "Sinais gerais" }));
    const notes = section.getAllByLabelText("Observações");
    expect(notes).toHaveLength(3);
    expect((notes[0] as HTMLInputElement).value).toBe("Palidez leve.");
    expect((notes[2] as HTMLInputElement).value).toBe("");
    expect(section.queryAllByRole("button", { pressed: true })).toHaveLength(1);
  });
});

describe("SessionForm, retracting a recorded session", () => {
  const WRONG_PATIENT = "Sessão registrada no paciente errado.";

  // Fills one instrument of every kind a session can own, so a retraction that
  // reached only the header would leave something standing.
  function sessionOfEveryKind(): SessionDraft {
    const base = blankSessionDraft();
    return {
      ...base,
      header: { ...base.header, date: "2026-09-01", practitioner: "Marina" },
      lesions: { ...base.lesions, mucositisGrade: 2, description: "Úlcera em palato" },
      applications: base.applications.map((a, i) =>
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
          moment: "antes",
          contentHash: "hash-antes",
          width: 100,
          height: 200,
          capturedAt: 1_700_000_000_000,
        },
      ],
    };
  }

  async function recordedSession() {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    const sessionId = await record(e, sessionOfEveryKind());
    const detail = e.record.select(sessionDetail(sessionId)).get();
    if (!detail) throw new Error("expected the recorded session to resolve");
    return {
      e,
      sessionId,
      owned: [
        detail.header,
        ...detail.assessments,
        ...detail.applications,
        ...(detail.exam ? [detail.exam] : []),
        ...detail.photos,
      ],
    };
  }

  it("will not retract anything until a reason is typed", async () => {
    const { e, sessionId } = await recordedSession();

    renderEditSession(e, sessionId);
    await userEvent.click(screen.getByRole("button", { name: "Retratar a sessão inteira" }));
    const confirm = screen.getByRole("button", {
      name: "Confirmar retratação",
    }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);

    await userEvent.click(confirm);
    expect(e.record.select(sessionDetail(sessionId)).get()).toBeDefined();

    await userEvent.type(screen.getByLabelText("Motivo da retratação"), WRONG_PATIENT);
    expect(confirm.disabled).toBe(false);

    await userEvent.click(confirm);
    expect(e.record.select(sessionDetail(sessionId)).get()).toBeUndefined();
  });

  it("withdraws every operation the session owns, not only its header", async () => {
    const { e, sessionId, owned } = await recordedSession();
    expect(new Set(owned.map((op) => op.entity.kind))).toEqual(
      new Set(["session", "assessment", "application", "exam", "photo"]),
    );

    renderEditSession(e, sessionId);
    await userEvent.click(screen.getByRole("button", { name: "Retratar a sessão inteira" }));
    await userEvent.type(screen.getByLabelText("Motivo da retratação"), WRONG_PATIENT);
    await userEvent.click(screen.getByRole("button", { name: "Confirmar retratação" }));

    expect(e.record.select(sessionList("p1")).get()).toEqual([]);
    // Read through the audit, the one projection that keeps a retracted operation
    // visible: every other projection hides it, which is how this bug would look fixed.
    const audit = e.record.select(patientAudit("p1")).get();
    const log = e.replication.export({});
    for (const op of owned) {
      expect(audit.find((entry) => entry.opId === op.opId)?.retracted).toBe(true);
      expect(audit.find((entry) => entry.amends === op.opId)?.summary).toContain(WRONG_PATIENT);
      // Nothing was deleted: the original operation is still in the log.
      expect(log.some((o) => o.id === op.opId)).toBe(true);
    }
  });

  it("returns to the patient once the session is retracted", async () => {
    const { e, sessionId } = await recordedSession();

    renderEditSession(e, sessionId);
    await userEvent.click(screen.getByRole("button", { name: "Retratar a sessão inteira" }));
    await userEvent.type(screen.getByLabelText("Motivo da retratação"), WRONG_PATIENT);
    await userEvent.click(screen.getByRole("button", { name: "Confirmar retratação" }));

    expect(await screen.findByText("profile")).toBeDefined();
  });

  it("spells the retraction notice with its accents", async () => {
    const { e, sessionId } = await recordedSession();

    renderEditSession(e, sessionId);
    await userEvent.click(screen.getByRole("button", { name: "Retratar a sessão inteira" }));

    expect(screen.getByText(/A retratação retira/).textContent).toBe(
      "A retratação retira a sessão inteira, com as avaliações, aplicações, exames e fotos " +
        "registrados nela. Nada é apagado: cada registro continua no histórico do paciente, com o " +
        "motivo ao lado.",
    );
  });

  it("offers nothing to retract while a new session is being recorded", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));

    renderNewSession(e);

    expect(screen.queryByRole("button", { name: "Retratar a sessão inteira" })).toBeNull();
    expect(screen.queryByLabelText("Motivo da retratação")).toBeNull();
    expect(screen.getByRole("button", { name: "Salvar" })).toBeDefined();
  });
});
