import {
  attribute,
  createEngine,
  memoryStore,
  type OpDraft,
  type OpId,
  WORKSPACE,
} from "@multi-class-crdt/engine";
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
import { describe, expect, it, vi } from "vitest";
import { EngineTestProvider } from "../../engine-context.js";
import { type EraseOutcome, type SyncState, SyncTestProvider } from "../../sync-context.js";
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

type Erase = (opIds: readonly OpId[]) => Promise<EraseOutcome>;

/** The screen reads sync state for the erasure action; these tests are about everything else. */
function syncState(erase: Erase): SyncState {
  return {
    status: "ready",
    pendingToPublish: 0,
    divergences: [],
    gaps: {},
    unreadable: 0,
    syncing: false,
    lastError: null,
    fetchPhoto: async () => false,
    photos: null,
    syncNow: async () => {},
    erase,
  };
}

async function mount(
  status: "in_treatment" | "completed" | "deceased" | "unresolved",
  seed?: (e: Engine) => Promise<void>,
  erase: Erase = async () => ({ ok: true }),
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
        <SyncTestProvider state={syncState(erase)}>
          <Routes>
            <Route path="/patients/:id" element={<PatientProfile />} />
          </Routes>
        </SyncTestProvider>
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
          <SyncTestProvider state={syncState(async () => ({ ok: true }))}>
            <Routes>
              <Route path="/patients/:id" element={<PatientProfile />} />
            </Routes>
          </SyncTestProvider>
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
    expect(screen.getByText("Dados socioeconômicos")).toBeDefined();
    expect(screen.getByText("Índice CPOD / ceo-d")).toBeDefined();
    expect(screen.getByText("Observações importantes")).toBeDefined();
    expect(screen.getByText("Situação")).toBeDefined();
    expect(screen.getByText("Sessões de laserterapia")).toBeDefined();
    expect(screen.getByText("Sessões")).toBeDefined();
    expect(screen.getByText("Última mucosite")).toBeDefined();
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
          <SyncTestProvider state={syncState(async () => ({ ok: true }))}>
            <Routes>
              <Route path="/patients/:id" element={<PatientProfile />} />
            </Routes>
          </SyncTestProvider>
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

describe("PatientProfile erasure", () => {
  async function openErasure(erase: Erase) {
    const e = await mount("in_treatment", undefined, erase);
    await userEvent.click(screen.getByRole("button", { name: "Apagar este cadastro" }));
    return e;
  }

  it("says what erasure reaches, before anything is apagado", async () => {
    await openErasure(async () => ({ ok: true }));

    const notice = screen.getByText(/Apagar é definitivo/).parentElement;
    expect(notice?.textContent).toContain("Para corrigir um erro, edite o registro");
    expect(notice?.textContent).toContain(
      "sai deste aparelho e dos outros conforme cada um se conectar",
    );
    expect(notice?.textContent).toContain("quem apagou, quando e por quê");
    // Erasure now takes the photographs with it, so the notice must not say they stay here.
    expect(notice?.textContent).not.toContain("fotos");
  });

  it("requires a reason before it will erase", async () => {
    const erase = vi.fn<Erase>(async () => ({ ok: true }));
    await openErasure(erase);

    const confirm = screen.getByRole("button", { name: "Confirmar apagamento" });
    expect(confirm.hasAttribute("disabled")).toBe(true);

    await userEvent.type(screen.getByLabelText("Motivo do apagamento"), "   ");
    expect(
      screen.getByRole("button", { name: "Confirmar apagamento" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(erase).not.toHaveBeenCalled();
  });

  it("names every operation in the patient's scope, the content key included", async () => {
    const erase = vi.fn<Erase>(async () => ({ ok: true }));
    const e = await openErasure(erase);
    const scopeIds = e.replication
      .export({})
      .filter((op) => op.scope === "p1")
      .map((op) => op.id);

    await userEvent.type(screen.getByLabelText("Motivo do apagamento"), "Cadastro duplicado.");
    await userEvent.click(screen.getByRole("button", { name: "Confirmar apagamento" }));

    expect(erase).toHaveBeenCalledOnce();
    expect([...(erase.mock.calls[0]?.[0] ?? [])].sort()).toEqual([...scopeIds].sort());
  });

  it("records who erased and why, in the workspace scope so it outlives the record", async () => {
    const e = await openErasure(async () => ({ ok: true }));

    await userEvent.type(screen.getByLabelText("Motivo do apagamento"), "Cadastro duplicado.");
    await userEvent.click(screen.getByRole("button", { name: "Confirmar apagamento" }));

    const record = e.replication.export({}).find((op) => op.entity.kind === "erasure");
    if (record?.type !== "event") throw new Error("expected an erasure event");
    expect(record.scope).toBe(WORKSPACE);
    expect(record.entity.id).toBe("p1");
    expect(record.actor).toBe("ana");
    expect(record.payload).toEqual({ reason: "Cadastro duplicado." });
  });

  it("keeps the record on screen and says why when the mediador refuses", async () => {
    await openErasure(async () => ({ ok: false, error: "O mediador respondeu com erro." }));

    await userEvent.type(screen.getByLabelText("Motivo do apagamento"), "Cadastro duplicado.");
    await userEvent.click(screen.getByRole("button", { name: "Confirmar apagamento" }));

    expect(screen.getByRole("alert").textContent).toBe("O mediador respondeu com erro.");
    expect(screen.getByRole("heading", { name: "Ana Beatriz" })).toBeDefined();
  });
});

describe("PatientProfile, a long course of treatment", () => {
  async function mountWithSessions(count: number) {
    return mount("in_treatment", async (e) => {
      for (let i = 1; i <= count; i++) {
        await recordSessionOn(e, `2026-09-${String(i).padStart(2, "0")}`);
      }
    });
  }

  it("shows the most recent sessions and keeps the rest one tap away", async () => {
    await mountWithSessions(8);

    // Newest first, so the five shown are the five latest dates.
    expect(screen.getByText("2026-09-08")).toBeDefined();
    expect(screen.getByText("2026-09-04")).toBeDefined();
    expect(screen.queryByText("2026-09-03")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Ver todas as 8 sessões" }));

    expect(screen.getByText("2026-09-01")).toBeDefined();
    expect(screen.queryByRole("button", { name: /Ver todas/ })).toBeNull();
  });

  it("offers nothing to expand when every session already fits", async () => {
    await mountWithSessions(3);

    expect(screen.getByText("2026-09-01")).toBeDefined();
    expect(screen.queryByRole("button", { name: /Ver todas/ })).toBeNull();
  });
});

describe("PatientProfile, editing the record in place", () => {
  it("commits one change per edited field, and only on Salvar", async () => {
    const e = await mount("in_treatment");

    await userEvent.click(screen.getByText("Identificação"));
    await userEvent.type(screen.getByLabelText("Município de residência"), "Olinda");

    expect(e.record.select(patientProfile("p1")).get()?.city).toBeUndefined();

    await userEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));

    expect(e.record.select(patientProfile("p1")).get()?.city).toBe("Olinda");
    expect(screen.queryByRole("button", { name: "Salvar alterações" })).toBeNull();
  });

  it("offers the IBGE options for a closed field rather than free text", async () => {
    await mount("in_treatment");

    await userEvent.click(screen.getByText("Dados socioeconômicos"));
    const race = screen.getByLabelText("Cor ou raça");

    expect(race.tagName).toBe("SELECT");
    expect([...(race as HTMLSelectElement).options].map((o) => o.value)).toEqual([
      "",
      "Branca",
      "Preta",
      "Parda",
      "Amarela",
      "Indígena",
    ]);
  });
});
