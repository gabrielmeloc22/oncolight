import { amend, createEngine, type Engine, event, memoryStore } from "@multi-class-crdt/engine";
import {
  createPatient,
  patientProfile,
  schemaOncoLight,
  updatePatient,
} from "@multi-class-crdt/schema-oncolight";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { EngineTestProvider } from "../../engine-context.js";
import { DivergenceReview } from "./DivergenceReview.js";

function engineAs(actor: string, replica: string) {
  return createEngine({
    store: memoryStore(),
    schema: schemaOncoLight,
    actor: actor as never,
    replica: replica as never,
  });
}

function mount(e: Engine) {
  render(
    <MemoryRouter>
      <EngineTestProvider engine={e}>
        <DivergenceReview />
      </EngineTestProvider>
    </MemoryRouter>,
  );
}

// Two engines that never saw each other's write — a genuine, causally-independent conflict.
async function concurrentPatientWrite(field: string, valueA: string, valueB: string) {
  const a = await engineAs("ana", "aparelho-1");
  await a.record.commit(createPatient("p1", { name: "Ana", [field]: valueA }));
  const b = await engineAs("bruna", "aparelho-2");
  await b.record.commit(createPatient("p1", { [field]: valueB }));
  await a.replication.import(b.replication.export({}));
  return a;
}

describe("DivergenceReview", () => {
  it("says so when there is nothing to review", async () => {
    mount(await engineAs("ana", "aparelho-1"));
    expect(screen.getByText("Nenhuma divergência aguardando revisão.")).toBeDefined();
  });

  it("lists a value divergence, expandable to both candidates with author, device and the displayed one marked", async () => {
    const e = await concurrentPatientWrite("diagnosis", "LLA", "LMA");
    mount(e);

    await userEvent.click(screen.getByText("Ana · Diagnóstico"));

    expect(screen.getByText("LLA")).toBeDefined();
    expect(screen.getByText("LMA")).toBeDefined();
    expect(screen.getByText(/ana · Aparelho aparelho-1/)).toBeDefined();
    expect(screen.getByText(/bruna · Aparelho aparelho-2/)).toBeDefined();
    expect(screen.getByText("Exibido")).toBeDefined();
  });

  it("resolves by keeping a candidate, and the divergence disappears", async () => {
    const e = await concurrentPatientWrite("diagnosis", "LLA", "LMA");
    mount(e);
    await userEvent.click(screen.getByText("Ana · Diagnóstico"));

    const row = screen.getByText("LMA").closest("li");
    if (!row) throw new Error("expected the candidate row");
    await userEvent.click(within(row).getByRole("button", { name: "Manter este" }));

    await waitFor(() =>
      expect(screen.getByText("Nenhuma divergência aguardando revisão.")).toBeDefined(),
    );
    expect(e.record.select(patientProfile("p1")).get()?.diagnosis).toBe("LMA");
  });

  it("resolves by writing a value neither candidate held", async () => {
    const e = await concurrentPatientWrite("diagnosis", "LLA", "LMA");
    mount(e);
    await userEvent.click(screen.getByText("Ana · Diagnóstico"));

    const input = screen.getByLabelText("Novo valor para Diagnóstico");
    await userEvent.type(input, "Leucemia mieloide aguda");
    await userEvent.click(screen.getByRole("button", { name: "Escrever outro valor" }));

    await waitFor(() =>
      expect(screen.getByText("Nenhuma divergência aguardando revisão.")).toBeDefined(),
    );
    expect(e.record.select(patientProfile("p1")).get()?.diagnosis).toBe(
      "Leucemia mieloide aguda",
    );
  });

  it("falls back to the raw field key when PatientForm has no label for it", async () => {
    const e = await concurrentPatientWrite("sex", "feminino", "masculino");
    mount(e);
    expect(screen.getByText("Ana · sex")).toBeDefined();
  });

  it("renders a status divergence read-only, with no way to resolve it", async () => {
    const a = await engineAs("ana", "aparelho-1");
    await a.record.commit(createPatient("p1", { name: "Ana" }));
    await a.record.commit(updatePatient("p1", { status: "completed" }));
    const b = await engineAs("bruna", "aparelho-2");
    await b.record.commit(updatePatient("p1", { status: "in_treatment" }));
    await a.replication.import(b.replication.export({}));
    mount(a);

    await userEvent.click(screen.getByText("Ana · status"));

    expect(
      screen.getByText(
        "Um óbito registrado não é substituído por escrita posterior. Somente uma retratação " +
          "explícita desfaz esse registro, e ela fica visível no histórico do paciente.",
      ),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "Manter este" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Escrever outro valor" })).toBeNull();
  });

  it("renders a correction conflict read-only, counted but not actionable", async () => {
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
    mount(a);

    await userEvent.click(screen.getByText("Ana · Correção de registro"));

    expect(
      screen.getByText(
        "Duas pessoas corrigiram o mesmo registro de formas diferentes. Esta tela ainda não " +
          "permite escolher entre elas; reveja o histórico do paciente para decidir.",
      ),
    ).toBeDefined();
    expect(screen.getAllByText("Correção do registro de sessão")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Manter este" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Escrever outro valor" })).toBeNull();
  });
});
