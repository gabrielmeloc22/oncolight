import { amend, createEngine, type Engine, event, memoryStore } from "@multi-class-crdt/engine";
import {
  createPatient,
  patientAudit,
  patientProfile,
  schemaOncoLight,
  updatePatient,
} from "@multi-class-crdt/schema-oncolight";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

// Two engines that concurrently correct the same operation, never having seen each other's amendment.
async function concurrentCorrection() {
  const a = await engineAs("ana", "aparelho-1");
  await a.record.commit([event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" })]);
  await a.record.commit(createPatient("p1", { name: "Ana" }));
  const original = a.replication.export({}).find((op) => op.entity.kind === "session");
  if (!original) throw new Error("expected the session event to be in the log");

  const b = await engineAs("bruna", "aparelho-2");
  await b.replication.import([original]);
  await a.record.commit([
    amend({ kind: "session", id: "s1" }, "p1", original.id, { replaces: { date: "2026-09-02" } }),
  ]);
  await b.record.commit([
    amend({ kind: "session", id: "s1" }, "p1", original.id, { replaces: { date: "2026-09-03" } }),
  ]);
  await a.replication.import(b.replication.export(a.replication.vv()));
  return a;
}

describe("DivergenceReview", () => {
  // Mirrors production: thisReplicaId() is what createEngine's own replica is built from.
  beforeEach(() => localStorage.setItem("oncolight.replica.id", "aparelho-1"));
  afterEach(() => localStorage.clear());

  it("says so when there is nothing to review", async () => {
    mount(await engineAs("ana", "aparelho-1"));
    expect(screen.getByText("Nenhuma divergência aguardando revisão.")).toBeDefined();
  });

  it("lists a value divergence, expandable to both candidates with device and the displayed one marked", async () => {
    const e = await concurrentPatientWrite("diagnosis", "LLA", "LMA");
    mount(e);

    await userEvent.click(screen.getByText("Diagnóstico"));

    expect(screen.getByText("LLA")).toBeDefined();
    expect(screen.getByText("LMA")).toBeDefined();
    expect(screen.getByText(/Este aparelho · /)).toBeDefined();
    expect(screen.getByText(/Outro aparelho · /)).toBeDefined();
    expect(screen.getByText("Exibido")).toBeDefined();
  });

  it("resolves by keeping a candidate, and the divergence disappears", async () => {
    const e = await concurrentPatientWrite("diagnosis", "LLA", "LMA");
    mount(e);
    await userEvent.click(screen.getByText("Diagnóstico"));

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
    await userEvent.click(screen.getByText("Diagnóstico"));

    const input = screen.getByLabelText("Novo valor para Diagnóstico");
    await userEvent.type(input, "Leucemia mieloide aguda");
    await userEvent.click(screen.getByRole("button", { name: "Escrever outro valor" }));

    await waitFor(() =>
      expect(screen.getByText("Nenhuma divergência aguardando revisão.")).toBeDefined(),
    );
    expect(e.record.select(patientProfile("p1")).get()?.diagnosis).toBe("Leucemia mieloide aguda");
  });

  it("falls back to the raw field key when PatientForm has no label for it", async () => {
    const e = await concurrentPatientWrite("sex", "feminino", "masculino");
    mount(e);
    expect(screen.getByText("sex")).toBeDefined();
  });

  it("keeps a status divergence off the list entirely — the record already stands", async () => {
    const a = await engineAs("ana", "aparelho-1");
    await a.record.commit(createPatient("p1", { name: "Ana" }));
    await a.record.commit(updatePatient("p1", { status: "completed" }));
    const b = await engineAs("bruna", "aparelho-2");
    await b.record.commit(updatePatient("p1", { status: "in_treatment" }));
    await a.replication.import(b.replication.export({}));
    mount(a);

    expect(screen.getByText("Nenhuma divergência aguardando revisão.")).toBeDefined();
  });

  describe("a correction conflict", () => {
    it("shows what each competing correction actually changed, alongside the original value", async () => {
      const a = await concurrentCorrection();
      mount(a);

      await userEvent.click(screen.getByText("Correção de registro"));

      expect(screen.getByText("date: 2026-09-01")).toBeDefined();
      expect(screen.getByText("date: 2026-09-02")).toBeDefined();
      expect(screen.getByText("date: 2026-09-03")).toBeDefined();
      expect(screen.getAllByRole("button", { name: "Manter esta correção" })).toHaveLength(2);
      expect(screen.queryByRole("button", { name: "Escrever outro valor" })).toBeNull();
    });

    it("resolves by keeping one correction: the divergence clears, and the losing one survives in the audit trail", async () => {
      const a = await concurrentCorrection();
      mount(a);

      await userEvent.click(screen.getByText("Correção de registro"));
      const row = screen.getByText("date: 2026-09-03").closest("li");
      if (!row) throw new Error("expected the candidate row");
      await userEvent.click(within(row).getByRole("button", { name: "Manter esta correção" }));

      await waitFor(() =>
        expect(screen.getByText("Nenhuma divergência aguardando revisão.")).toBeDefined(),
      );

      // Two original corrections plus the one just committed to settle it — none deleted, none retracted.
      const trail = a.record.select(patientAudit("p1")).get();
      const corrections = trail.filter(
        (entry) => entry.type === "amendment" && entry.kind === "session",
      );
      expect(corrections).toHaveLength(3);
      expect(corrections.every((entry) => !entry.retracted)).toBe(true);
    });
  });

  describe("grouped by patient", () => {
    it("shows one section per patient, with their own divergences beneath", async () => {
      const a = await engineAs("ana", "aparelho-1");
      await a.record.commit(createPatient("p1", { name: "Ana", diagnosis: "LLA" }));
      await a.record.commit(createPatient("p2", { name: "Lucas", diagnosis: "LMA" }));
      const b = await engineAs("bruna", "aparelho-2");
      await b.record.commit(createPatient("p1", { diagnosis: "LMC" }));
      await b.record.commit(createPatient("p2", { diagnosis: "LLC" }));
      await a.replication.import(b.replication.export({}));
      mount(a);

      const anaSection = screen.getByRole("heading", { name: "Ana" }).closest("section");
      const lucasSection = screen.getByRole("heading", { name: "Lucas" }).closest("section");
      if (!anaSection || !lucasSection) throw new Error("expected a section per patient");

      // The row title no longer names the patient — the section heading does — so
      // isolation is proven by expanding each row and checking its own candidates.
      await userEvent.click(within(anaSection).getByText("Diagnóstico"));
      expect(within(anaSection).getByText("LLA")).toBeDefined();
      expect(within(anaSection).getByText("LMC")).toBeDefined();
      expect(within(anaSection).queryByText("LMA")).toBeNull();
      expect(within(anaSection).queryByText("LLC")).toBeNull();

      await userEvent.click(within(lucasSection).getByText("Diagnóstico"));
      expect(within(lucasSection).getByText("LMA")).toBeDefined();
      expect(within(lucasSection).getByText("LLC")).toBeDefined();
      expect(within(lucasSection).queryByText("LLA")).toBeNull();
      expect(within(lucasSection).queryByText("LMC")).toBeNull();
    });
  });
});
