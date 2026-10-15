import { amend, createEngine, event, memoryStore } from "@multi-class-crdt/engine";
import {
  createPatient,
  registerActor,
  schemaOncoLight,
  updatePatient,
} from "@multi-class-crdt/schema-oncolight";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { describe, expect, it } from "vitest";
import { EngineTestProvider } from "../../engine-context.js";
import { PatientAudit } from "./PatientAudit.js";

type Engine = Awaited<ReturnType<typeof createEngine>>;

function engine() {
  return createEngine({
    store: memoryStore(),
    schema: schemaOncoLight,
    actor: "ana" as never,
    replica: "aparelho-1" as never,
  });
}

function mount(e: Engine) {
  render(
    <MemoryRouter initialEntries={["/patients/p1/history"]}>
      <EngineTestProvider engine={e}>
        <Routes>
          <Route path="/patients/:id/history" element={<PatientAudit />} />
        </Routes>
      </EngineTestProvider>
    </MemoryRouter>,
  );
}

describe("PatientAudit", () => {
  it("says so when the patient does not exist", async () => {
    mount(await engine());
    expect(screen.getByText("Paciente não encontrado.")).toBeDefined();
  });

  it("lists operations from the patient's scope, with author and device on every entry", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    await e.record.commit([event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" })]);
    mount(e);

    expect(screen.getByText("Ana Beatriz")).toBeDefined();
    expect(screen.getByText("Registro de sessão incluído")).toBeDefined();
    expect(screen.getByText("Cadastro atualizado: Nome do paciente")).toBeDefined();
    expect(screen.getAllByText(/ana · Aparelho aparelho-1/).length).toBe(2);
  });

  it("reads one filled-in form as one line, naming the fields in Portuguese", async () => {
    const e = await engine();

    await e.record.commit(
      createPatient("p1", { name: "Ana Beatriz", recordNumber: "0001", city: "Recife" }),
    );
    mount(e);

    expect(
      screen.getByText(
        "Cadastro atualizado: Nome do paciente, Prontuário, Município de residência",
      ),
    ).toBeDefined();
    expect(screen.queryByText(/Dado cadastral/)).toBeNull();
  });

  it("keeps a later edit on its own line instead of folding it into the first", async () => {
    let tick = 0;
    const e = await createEngine({
      store: memoryStore(),
      schema: schemaOncoLight,
      actor: "ana" as never,
      replica: "aparelho-1" as never,
      now: () => ++tick,
    });
    await e.record.commit(createPatient("p1", { name: "Ana", recordNumber: "0001" }));

    await e.record.commit(updatePatient("p1", { city: "Recife" }));
    mount(e);

    expect(screen.getByText("Cadastro atualizado: Nome do paciente, Prontuário")).toBeDefined();
    expect(screen.getByText("Cadastro atualizado: Município de residência")).toBeDefined();
  });

  it("never folds a retracted entry into a line about other fields", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana", diagnosis: "LLA" }));
    const wrong = e.record
      .history({ kind: "patient", id: "p1" })
      .get()
      .find((o) => o.type === "attribute" && o.field === "diagnosis");
    if (!wrong) throw new Error("expected the diagnosis operation in the trail");
    await e.record.commit([
      amend({ kind: "patient", id: "p1" }, "p1", wrong.id, {
        retracts: { reason: "Diagnóstico do paciente errado." },
      }),
    ]);
    mount(e);

    expect(screen.getByText("Cadastro atualizado: Diagnóstico")).toBeDefined();
    expect(screen.getByText("Cadastro atualizado: Nome do paciente")).toBeDefined();
  });

  it("shows the author's name, never the raw id", async () => {
    const e = await createEngine({
      store: memoryStore(),
      schema: schemaOncoLight,
      actor: "actor-1" as never,
      replica: "aparelho-1" as never,
    });
    await e.record.commit(registerActor("actor-1", "Ana"));
    await e.record.commit(createPatient("p1", { name: "Paciente" }));
    mount(e);

    expect(await screen.findByText(/Ana/)).toBeDefined();
    expect(screen.queryByText(/actor-1/)).toBeNull();
  });

  it("shows a retracted entry struck through, never absent", async () => {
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
    mount(e);

    const original = screen.getByText("Registro de sessão incluído");
    expect(original.className).toMatch(/line-through/);
    expect(screen.getByText("Retratado")).toBeDefined();
    expect(
      screen.getByText("Retratação do registro de sessão: Sessão registrada no paciente errado."),
    ).toBeDefined();
  });

  it("nests a correction under the entry it corrects", async () => {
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
    mount(e);

    const original = screen.getByText("Registro de sessão incluído");
    const correction = screen.getByText("Correção do registro de sessão");
    expect(original.closest("li")?.contains(correction)).toBe(true);
  });
});
