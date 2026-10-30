import { attribute, createEngine, memoryStore, type OpDraft } from "@multi-class-crdt/engine";
import {
  blankSessionDraft,
  changeStatus,
  createPatient,
  decideSamePatient,
  patientProfile,
  recordSession,
  schemaOncoLight,
} from "@multi-class-crdt/schema-oncolight";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { describe, expect, it } from "vitest";
import { EngineTestProvider } from "../../engine-context.js";
import { PatientProfile } from "./PatientProfile.js";

type Engine = Awaited<ReturnType<typeof createEngine>>;

async function recordSessionOn(e: Engine, date: string): Promise<string> {
  const base = blankSessionDraft();
  const drafts = recordSession("p1", { ...base, header: { ...base.header, date } });
  await e.record.commit(drafts);
  const session = drafts.find((d) => d.entity.kind === "session");
  if (!session) throw new Error("recordSession emitted no session event");
  return session.entity.id;
}

async function mount(
  status: "in_treatment" | "completed" | "deceased" | "unresolved",
  seed?: (e: Engine) => Promise<void>,
) {
  const e = await createEngine({
    store: memoryStore(),
    schema: schemaOncoLight,
    actor: "ana" as never,
    replica: "a" as never,
  });
  await e.record.commit(createPatient("p1", { name: "Ana Beatriz", diagnosis: "LLA" }));
  // "unresolved" isn't a real Status — a raw operation simulates a value written by a schema version this replica doesn't declare.
  await e.record.commit(
    status === "unresolved"
      ? [attribute({ kind: "patient", id: "p1" }, "p1", "status", "em_remissao")]
      : changeStatus("p1", status),
  );
  if (seed) await seed(e);
  render(
    <MemoryRouter initialEntries={["/patients/p1"]}>
      <EngineTestProvider engine={e}>
        <Routes>
          <Route path="/patients/:id" element={<PatientProfile />} />
        </Routes>
      </EngineTestProvider>
    </MemoryRouter>,
  );
  return e;
}

describe("PatientProfile", () => {
  it("shows the projected attributes", async () => {
    await mount("in_treatment");
    expect(screen.getByRole("heading", { name: "Ana Beatriz" })).toBeDefined();
    expect(screen.getByText("LLA")).toBeDefined();
  });

  it("names the current situation, so it is not inferable only from the buttons", async () => {
    await mount("completed");
    expect(screen.getByText("Tratamento finalizado")).toBeDefined();
  });

  it("says plainly when it cannot read the recorded situation", async () => {
    await mount("unresolved");
    expect(screen.getByText("Situação não reconhecida")).toBeDefined();
    expect(screen.getByText(/não reconhece a situação registrada/)).toBeDefined();
    expect(screen.queryByText("Em tratamento")).toBeNull();
  });

  it("allows relapse: completed goes back to in treatment", async () => {
    const e = await mount("completed");
    await userEvent.click(screen.getByRole("button", { name: "Registrar recidiva" }));
    expect(e.record.select(patientProfile("p1")).get()?.status).toBe("in_treatment");
  });

  it("recording death requires confirmation, because it is irreversible", async () => {
    const e = await mount("in_treatment");
    await userEvent.click(screen.getByRole("button", { name: "Registrar óbito" }));
    expect(e.record.select(patientProfile("p1")).get()?.status).toBe("in_treatment");
    await userEvent.click(screen.getByRole("button", { name: "Confirmar óbito" }));
    expect(e.record.select(patientProfile("p1")).get()?.status).toBe("deceased");
  });

  it("allows recording death from completed, not only from in_treatment", async () => {
    const e = await mount("completed");
    await userEvent.click(screen.getByRole("button", { name: "Registrar óbito" }));
    await userEvent.click(screen.getByRole("button", { name: "Confirmar óbito" }));
    expect(e.record.select(patientProfile("p1")).get()?.status).toBe("deceased");
  });

  // The absorbing state stops a later write from displacing this, but the operation can still be retracted.
  it("once deceased, no action changes the status, and says what that means", async () => {
    await mount("deceased");
    expect(screen.queryByRole("button", { name: /Registrar/ })).toBeNull();
    const note = screen.getByText(/Nenhuma outra situação registrada depois/);
    expect(note.textContent).toContain("retratação");
    expect(note.textContent).toContain("histórico");
    expect(screen.queryByText(/não pode ser alterada/i)).toBeNull();
  });

  it("says so when no session has been recorded yet", async () => {
    await mount("in_treatment");
    expect(screen.getByText("Nenhuma sessão registrada.")).toBeDefined();
  });

  it("lists recorded sessions, newest first, each linking to its own edit route", async () => {
    const ids: string[] = [];
    await mount("in_treatment", async (e) => {
      ids.push(await recordSessionOn(e, "2026-09-01"));
      ids.push(await recordSessionOn(e, "2026-09-05"));
    });

    const links = screen.getAllByRole("link", { name: /2026-09-/ });
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      `/patients/p1/sessions/${ids[1]}`,
      `/patients/p1/sessions/${ids[0]}`,
    ]);
  });
});

describe("PatientProfile, a contradictory status", () => {
  it("surfaces contradictory situation writes as a finding, not a task, linking to the history", async () => {
    const a = await createEngine({
      store: memoryStore(),
      schema: schemaOncoLight,
      actor: "ana" as never,
      replica: "aparelho-1" as never,
    });
    await a.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    await a.record.commit(changeStatus("p1", "completed"));
    const b = await createEngine({
      store: memoryStore(),
      schema: schemaOncoLight,
      actor: "bruna" as never,
      replica: "aparelho-2" as never,
    });
    await b.record.commit(changeStatus("p1", "in_treatment"));
    await a.replication.import(b.replication.export({}));

    render(
      <MemoryRouter initialEntries={["/patients/p1"]}>
        <EngineTestProvider engine={a}>
          <Routes>
            <Route path="/patients/:id" element={<PatientProfile />} />
          </Routes>
        </EngineTestProvider>
      </MemoryRouter>,
    );

    const note = screen.getByText(/Houve registros contraditórios de situação/);
    expect(note.textContent).toContain(
      "Houve registros contraditórios de situação para este paciente, feitos por pessoas " +
        "diferentes. O registro atual permanece válido; veja os detalhes no",
    );
    const link = screen.getByRole("link", { name: "histórico do paciente" });
    expect(link.getAttribute("href")).toBe("/patients/p1/history");
  });

  it("says nothing when the situation was never written concurrently", async () => {
    await mount("in_treatment");
    expect(screen.queryByText(/registros contraditórios/)).toBeNull();
  });
});

describe("PatientProfile, retracting a death record", () => {
  it("requires a typed reason before it will retract anything", async () => {
    const e = await mount("deceased");
    await userEvent.click(screen.getByRole("button", { name: "Retratar o registro de óbito" }));

    const note = screen.getByText(/A retratação exige um motivo/);
    expect(note.textContent).toContain('Ao confirmar, o paciente volta para "Em tratamento".');

    const confirm = screen.getByRole("button", {
      name: "Confirmar retratação",
    }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);

    await userEvent.type(screen.getByLabelText("Motivo da retratação"), "Registro equivocado.");
    expect(confirm.disabled).toBe(false);

    await userEvent.click(confirm);
    expect(e.record.select(patientProfile("p1")).get()?.status).toBe("in_treatment");
  });

  it("returns to whatever reversible situation last stood, not always to in_treatment", async () => {
    const e = await mount("in_treatment", async (a) => {
      await a.record.commit(changeStatus("p1", "completed"));
      await a.record.commit(changeStatus("p1", "deceased"));
    });
    await userEvent.click(screen.getByRole("button", { name: "Retratar o registro de óbito" }));
    const note = screen.getByText(/A retratação exige um motivo/);
    expect(note.textContent).toContain(
      'Ao confirmar, o paciente volta para "Tratamento finalizado".',
    );

    await userEvent.type(
      screen.getByLabelText("Motivo da retratação"),
      "Engano de outro aparelho.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Confirmar retratação" }));
    expect(e.record.select(patientProfile("p1")).get()?.status).toBe("completed");
  });

  it("withdraws every standing death operation, not only the one shown, when two devices recorded it concurrently", async () => {
    const e = await mount("deceased", async (a) => {
      const b = await createEngine({
        store: memoryStore(),
        schema: schemaOncoLight,
        actor: "bruna" as never,
        replica: "b" as never,
      });
      await b.record.commit(changeStatus("p1", "deceased"));
      await a.replication.import(b.replication.export({}));
    });

    await userEvent.click(screen.getByRole("button", { name: "Retratar o registro de óbito" }));
    await userEvent.type(screen.getByLabelText("Motivo da retratação"), "Duplicidade de registro.");
    await userEvent.click(screen.getByRole("button", { name: "Confirmar retratação" }));

    expect(e.record.select(patientProfile("p1")).get()?.status).toBe("in_treatment");
  });

  it("brings back the ordinary situation controls once retracted", async () => {
    const e = await mount("deceased");
    await userEvent.click(screen.getByRole("button", { name: "Retratar o registro de óbito" }));
    await userEvent.type(screen.getByLabelText("Motivo da retratação"), "Registro equivocado.");
    await userEvent.click(screen.getByRole("button", { name: "Confirmar retratação" }));

    expect(screen.queryByRole("button", { name: "Retratar o registro de óbito" })).toBeNull();
    expect(screen.getByRole("button", { name: "Registrar óbito" })).toBeDefined();
    expect(e.record.select(patientProfile("p1")).get()?.status).toBe("in_treatment");
  });
});

describe("PatientProfile copy", () => {
  it("spells the section headings with their accents", async () => {
    await mount("in_treatment");
    expect(screen.getByText("Identificação")).toBeDefined();
    expect(screen.getByText("Situação")).toBeDefined();
    expect(screen.getByText("Sessões registradas")).toBeDefined();
    expect(screen.getByText("Sessões")).toBeDefined();
    expect(screen.getByText("Última sessão")).toBeDefined();
  });

  it("spells the irreversibility warning with its accents", async () => {
    await mount("in_treatment");
    await userEvent.click(screen.getByRole("button", { name: "Registrar óbito" }));
    const warning = screen.getByText(/Registrar óbito/);
    expect(warning.textContent).toContain("prevalece");
    expect(warning.textContent).toContain("retratação");
    expect(warning.textContent).toContain("histórico");
  });
});

describe("PatientProfile and an absorbed record", () => {
  async function mountAt(path: string, drafts: readonly OpDraft[]) {
    const e = await createEngine({
      store: memoryStore(),
      schema: schemaOncoLight,
      actor: "ana" as never,
      replica: "a" as never,
    });
    await e.record.commit([
      ...createPatient("p1", { name: "Ana Beatriz", diagnosis: "LLA" }),
      ...createPatient("p2", { name: "Ana B.", diagnosis: "LLA" }),
      ...drafts,
    ]);
    render(
      <MemoryRouter initialEntries={[path]}>
        <EngineTestProvider engine={e}>
          <Routes>
            <Route path="/patients/:id" element={<PatientProfile />} />
          </Routes>
        </EngineTestProvider>
      </MemoryRouter>,
    );
    return e;
  }

  it("opens the record that stands when the one in the link was absorbed", async () => {
    await mountAt("/patients/p2", decideSamePatient("p2", "p1"));
    expect(screen.getByRole("heading", { name: "Ana Beatriz" })).toBeDefined();
    expect(screen.queryByRole("heading", { name: "Ana B." })).toBeNull();
  });

  it("says why the record on screen is not the one that was asked for", async () => {
    await mountAt("/patients/p2", decideSamePatient("p2", "p1"));
    const notice = screen.getByText(/foi unificado com este/);
    expect(notice.textContent).toContain("mesma criança");
    expect(notice.textContent).toContain("Nada foi apagado");
  });

  it("says nothing of the sort on a record nobody absorbed", async () => {
    await mountAt("/patients/p1", decideSamePatient("p2", "p1"));
    expect(screen.getByRole("heading", { name: "Ana Beatriz" })).toBeDefined();
    expect(screen.queryByText(/foi unificado com este/)).toBeNull();
  });
});
