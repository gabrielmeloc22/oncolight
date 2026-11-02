import { amend, createEngine, type Engine, event, memoryStore } from "@multi-class-crdt/engine";
import {
  createPatient,
  decideDistinctPatients,
  decideSamePatient,
  patientAudit,
  patientProfile,
  registerActor,
  schemaOncoLight,
  sessionDetail,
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

// Mirrors the real flow (amendSession resubmits the whole header): each candidate
// replaces every field, so the union of what differs may be just one of them.
async function concurrentSessionCorrection(
  original: Record<string, string>,
  replacesA: Record<string, string>,
  replacesB: Record<string, string>,
) {
  const a = await engineAs("ana", "aparelho-1");
  await a.record.commit([event({ kind: "session", id: "s1" }, "p1", original)]);
  await a.record.commit(createPatient("p1", { name: "Ana" }));
  const originalOp = a.replication.export({}).find((op) => op.entity.kind === "session");
  if (!originalOp) throw new Error("expected the session event to be in the log");

  const b = await engineAs("bruna", "aparelho-2");
  await b.replication.import([originalOp]);
  await a.record.commit([
    amend({ kind: "session", id: "s1" }, "p1", originalOp.id, { replaces: replacesA }),
  ]);
  await b.record.commit([
    amend({ kind: "session", id: "s1" }, "p1", originalOp.id, { replaces: replacesB }),
  ]);
  await a.replication.import(b.replication.export(a.replication.vv()));
  return a;
}

// Three replicas, each correcting the same header without having seen either other
// amendment — a genuine three-way concurrent conflict, not two independent pairs.
async function concurrentSessionCorrectionTriple(
  original: Record<string, string>,
  replacesA: Record<string, string>,
  replacesB: Record<string, string>,
  replacesC: Record<string, string>,
) {
  const a = await engineAs("ana", "aparelho-1");
  await a.record.commit([event({ kind: "session", id: "s1" }, "p1", original)]);
  await a.record.commit(createPatient("p1", { name: "Ana" }));
  const originalOp = a.replication.export({}).find((op) => op.entity.kind === "session");
  if (!originalOp) throw new Error("expected the session event to be in the log");

  const b = await engineAs("bruna", "aparelho-2");
  await b.replication.import([originalOp]);
  const c = await engineAs("carla", "aparelho-3");
  await c.replication.import([originalOp]);

  await a.record.commit([
    amend({ kind: "session", id: "s1" }, "p1", originalOp.id, { replaces: replacesA }),
  ]);
  await b.record.commit([
    amend({ kind: "session", id: "s1" }, "p1", originalOp.id, { replaces: replacesB }),
  ]);
  await c.record.commit([
    amend({ kind: "session", id: "s1" }, "p1", originalOp.id, { replaces: replacesC }),
  ]);

  await a.replication.import(b.replication.export(a.replication.vv()));
  await a.replication.import(c.replication.export(a.replication.vv()));
  return a;
}

// One replica retracts the whole record while another only corrects a field — a real
// disagreement about whether the record should exist, never combinable.
async function concurrentRetractionAndCorrection(
  original: Record<string, string>,
  reason: string,
  replaces: Record<string, string>,
) {
  const a = await engineAs("ana", "aparelho-1");
  await a.record.commit([event({ kind: "session", id: "s1" }, "p1", original)]);
  await a.record.commit(createPatient("p1", { name: "Ana" }));
  const originalOp = a.replication.export({}).find((op) => op.entity.kind === "session");
  if (!originalOp) throw new Error("expected the session event to be in the log");

  const b = await engineAs("bruna", "aparelho-2");
  await b.replication.import([originalOp]);
  await a.record.commit([
    amend({ kind: "session", id: "s1" }, "p1", originalOp.id, { retracts: { reason } }),
  ]);
  await b.record.commit([amend({ kind: "session", id: "s1" }, "p1", originalOp.id, { replaces })]);
  await a.replication.import(b.replication.export(a.replication.vv()));
  return a;
}

// Two engines that concurrently correct the same instrument operation — a shape the
// review has no field labels for, unlike the session header.
async function concurrentAssessmentCorrection() {
  const a = await engineAs("ana", "aparelho-1");
  await a.record.commit([
    event({ kind: "assessment", id: "as1" }, "p1", { instrument: "oag", scores: {}, notes: "" }),
  ]);
  await a.record.commit(createPatient("p1", { name: "Ana" }));
  const originalOp = a.replication.export({}).find((op) => op.entity.kind === "assessment");
  if (!originalOp) throw new Error("expected the assessment event to be in the log");

  const b = await engineAs("bruna", "aparelho-2");
  await b.replication.import([originalOp]);
  await a.record.commit([
    amend({ kind: "assessment", id: "as1" }, "p1", originalOp.id, {
      replaces: { instrument: "oag", scores: { higiene: 2 }, notes: "" },
    }),
  ]);
  await b.record.commit([
    amend({ kind: "assessment", id: "as1" }, "p1", originalOp.id, {
      replaces: { instrument: "oag", scores: { higiene: 3 }, notes: "" },
    }),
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

  it("shows a registered author's name beside the device, never the raw id", async () => {
    const a = await engineAs("actor-1", "aparelho-1");
    await a.record.commit(registerActor("actor-1", "Ana"));
    await a.record.commit(createPatient("p1", { name: "Paciente", diagnosis: "LLA" }));
    const b = await engineAs("actor-2", "aparelho-2");
    await b.record.commit(registerActor("actor-2", "Bruna"));
    await b.record.commit(createPatient("p1", { diagnosis: "LMA" }));
    await a.replication.import(b.replication.export({}));
    mount(a);

    await userEvent.click(screen.getByText("Diagnóstico"));

    expect(screen.getByText(/Ana · Este aparelho/)).toBeDefined();
    expect(screen.getByText(/Bruna · Outro aparelho/)).toBeDefined();
    expect(screen.queryByText(/actor-1/)).toBeNull();
    expect(screen.queryByText(/actor-2/)).toBeNull();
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

  it("names a field in Portuguese rather than showing its key", async () => {
    const e = await concurrentPatientWrite("sex", "Feminino", "Masculino");
    mount(e);
    expect(screen.getByText("Sexo")).toBeDefined();
    expect(screen.queryByText("sex")).toBeNull();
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

      expect(screen.getByText("Data: 2026-09-01")).toBeDefined();
      expect(screen.getByText("Data: 2026-09-02")).toBeDefined();
      expect(screen.getByText("Data: 2026-09-03")).toBeDefined();
      expect(screen.getAllByRole("button", { name: "Manter esta correção" })).toHaveLength(2);
      expect(screen.queryByRole("button", { name: "Escrever outro valor" })).toBeNull();
    });

    it("resolves by keeping one correction: the divergence clears, and the losing one survives in the audit trail", async () => {
      const a = await concurrentCorrection();
      mount(a);

      await userEvent.click(screen.getByText("Correção de registro"));
      const row = screen.getByText("Data: 2026-09-03").closest("li");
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

    // The bug: this used to dump every field of every payload, English keys included,
    // even the ones nobody touched.
    it("shows only the field that actually differs, hiding every field identical across original and both corrections", async () => {
      const header = {
        date: "2026-09-17",
        practitioner: "",
        complaint: "dor no palato mole",
        indication: "tratamento",
        acceptability: "boa",
        oralHygiene: "",
        notes: "",
      };
      const a = await concurrentSessionCorrection(
        header,
        { ...header, notes: "obs obs obs" },
        { ...header, notes: "abc abc abc" },
      );
      mount(a);

      await userEvent.click(screen.getByText("Correção de registro"));

      // The one field that differs, labelled in Portuguese, empty read as empty.
      expect(screen.getByText("Observações: —")).toBeDefined();
      expect(screen.getByText("Observações: obs obs obs")).toBeDefined();
      expect(screen.getByText("Observações: abc abc abc")).toBeDefined();

      // Every other field is identical across original and both candidates — noise, hidden.
      expect(screen.queryByText(/^Data:/)).toBeNull();
      expect(screen.queryByText(/^Extensionista:/)).toBeNull();
      expect(screen.queryByText(/^Queixa principal:/)).toBeNull();
      expect(screen.queryByText(/^Indicação da laserterapia:/)).toBeNull();
      expect(screen.queryByText(/^Aceitabilidade:/)).toBeNull();
      expect(screen.queryByText(/^Higiene oral:/)).toBeNull();
    });

    it("renders a coded value as its Portuguese label, never its stored key", async () => {
      const header = {
        date: "2026-09-17",
        practitioner: "",
        complaint: "dor no palato mole",
        indication: "tratamento",
        acceptability: "regular",
        oralHygiene: "",
        notes: "",
      };
      const a = await concurrentSessionCorrection(
        header,
        { ...header, acceptability: "boa" },
        { ...header, acceptability: "otima" },
      );
      mount(a);

      await userEvent.click(screen.getByText("Correção de registro"));

      expect(screen.getByText("Aceitabilidade: Regular")).toBeDefined();
      expect(screen.getByText("Aceitabilidade: Boa")).toBeDefined();
      expect(screen.getByText("Aceitabilidade: Ótima")).toBeDefined();
      expect(screen.queryByText("Aceitabilidade: otima")).toBeNull();
      expect(screen.queryByText("Aceitabilidade: boa")).toBeNull();
    });

    it("falls back to a neutral pt-BR description for a non-session correction, never a raw key dump", async () => {
      const a = await concurrentAssessmentCorrection();
      mount(a);

      await userEvent.click(screen.getByText("Correção de registro"));

      expect(screen.getAllByText("Correção do registro de avaliação")).toHaveLength(2);
      expect(screen.queryByText(/instrument:/)).toBeNull();
      expect(screen.queryByText(/scores:/)).toBeNull();
    });

    it("never offers to combine a non-session correction, which has no per-field diff", async () => {
      const a = await concurrentAssessmentCorrection();
      mount(a);

      await userEvent.click(screen.getByText("Correção de registro"));

      expect(screen.queryByRole("button", { name: "Manter as duas" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Manter todas as correções" })).toBeNull();
    });

    describe("combining non-overlapping corrections", () => {
      const header = {
        date: "2026-09-17",
        practitioner: "",
        complaint: "dor no palato mole",
        indication: "tratamento",
        acceptability: "boa",
        oralHygiene: "",
        notes: "",
      };

      it("offers to keep both when two corrections change different fields, and combining keeps both", async () => {
        const a = await concurrentSessionCorrection(
          header,
          { ...header, complaint: "queixa revisada" },
          { ...header, notes: "observação revisada" },
        );
        mount(a);

        await userEvent.click(screen.getByText("Correção de registro"));
        await userEvent.click(screen.getByRole("button", { name: "Manter as duas" }));

        await waitFor(() =>
          expect(screen.getByText("Nenhuma divergência aguardando revisão.")).toBeDefined(),
        );
        expect(a.record.select(sessionDetail("s1")).get()?.header.payload).toEqual({
          ...header,
          complaint: "queixa revisada",
          notes: "observação revisada",
        });
      });

      it("does not offer to combine when two corrections change the same field", async () => {
        const a = await concurrentSessionCorrection(
          header,
          { ...header, notes: "obs obs obs" },
          { ...header, notes: "abc abc abc" },
        );
        mount(a);

        await userEvent.click(screen.getByText("Correção de registro"));

        expect(screen.queryByRole("button", { name: "Manter as duas" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Manter todas as correções" })).toBeNull();
      });

      it("offers to keep all three when three corrections change disjoint fields, with wording that fits three", async () => {
        const a = await concurrentSessionCorrectionTriple(
          header,
          { ...header, complaint: "queixa revisada" },
          { ...header, notes: "observação revisada" },
          { ...header, oralHygiene: "boa" },
        );
        mount(a);

        await userEvent.click(screen.getByText("Correção de registro"));
        expect(screen.queryByRole("button", { name: "Manter as duas" })).toBeNull();
        await userEvent.click(screen.getByRole("button", { name: "Manter todas as correções" }));

        await waitFor(() =>
          expect(screen.getByText("Nenhuma divergência aguardando revisão.")).toBeDefined(),
        );
        expect(a.record.select(sessionDetail("s1")).get()?.header.payload).toEqual({
          ...header,
          complaint: "queixa revisada",
          notes: "observação revisada",
          oralHygiene: "boa",
        });
      });

      it("never offers to combine when a competing correction retracts the record instead of replacing a field", async () => {
        const a = await concurrentRetractionAndCorrection(header, "Sessão duplicada.", {
          ...header,
          complaint: "queixa revisada",
        });
        mount(a);

        await userEvent.click(screen.getByText("Correção de registro"));

        expect(screen.queryByRole("button", { name: "Manter as duas" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Manter todas as correções" })).toBeNull();
      });

      it("keeps every competing correction reachable in the audit trail after combining — nothing deleted", async () => {
        const a = await concurrentSessionCorrection(
          header,
          { ...header, complaint: "queixa revisada" },
          { ...header, notes: "observação revisada" },
        );
        mount(a);

        await userEvent.click(screen.getByText("Correção de registro"));
        await userEvent.click(screen.getByRole("button", { name: "Manter as duas" }));

        await waitFor(() =>
          expect(screen.getByText("Nenhuma divergência aguardando revisão.")).toBeDefined(),
        );

        // The two losing corrections plus the combined write — none deleted, none retracted.
        const trail = a.record.select(patientAudit("p1")).get();
        const corrections = trail.filter(
          (entry) => entry.type === "amendment" && entry.kind === "session",
        );
        expect(corrections).toHaveLength(3);
        expect(corrections.every((entry) => !entry.retracted)).toBe(true);
      });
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

describe("DivergenceReview, duplicate records", () => {
  // Two records sharing the schema's candidate key, written on one device.
  async function sharedRecordNumber() {
    const a = await engineAs("ana", "aparelho-1");
    await a.record.commit([
      ...createPatient("p1", {
        name: "Ana",
        recordNumber: "0001",
        birthDate: "2015-03-02",
        diagnosis: "LLA",
        city: "Recife",
      }),
      ...createPatient("p2", {
        name: "Ana Maria",
        recordNumber: "0001",
        birthDate: "2015-03-02",
        diagnosis: "LLA",
        city: "Olinda",
      }),
    ]);
    return a;
  }

  it("lists the pair, naming the field they share and enough of each record to tell them apart", async () => {
    mount(await sharedRecordNumber());

    expect(screen.getByRole("heading", { name: "Possíveis cadastros duplicados" })).toBeDefined();
    expect(screen.getByText("Prontuário em comum: 0001")).toBeDefined();
    expect(screen.getByText("Ana")).toBeDefined();
    expect(screen.getByText("Ana Maria")).toBeDefined();
    // The two records differ only by city, which is why it has to be on screen,
    // carrying the label the registration form uses rather than a bare value.
    expect(screen.getByText("Município de residência: Recife")).toBeDefined();
    expect(screen.getByText("Município de residência: Olinda")).toBeDefined();
    expect(screen.getByText(/Nada é apagado/)).toBeDefined();
  });

  it("stops listing the pair once a person says they are the same child", async () => {
    mount(await sharedRecordNumber());
    await userEvent.click(screen.getByRole("button", { name: "Mesma criança" }));

    await waitFor(() => {
      expect(screen.queryByText("Prontuário em comum: 0001")).toBeNull();
    });
    expect(screen.queryByRole("heading", { name: "Possíveis cadastros duplicados" })).toBeNull();
  });

  it("stops listing the pair once a person says they are different children", async () => {
    mount(await sharedRecordNumber());
    await userEvent.click(screen.getByRole("button", { name: "Crianças diferentes" }));

    await waitFor(() => {
      expect(screen.queryByText("Prontuário em comum: 0001")).toBeNull();
    });
  });

  it("keeps the pair and says so when two people decided it differently", async () => {
    const a = await sharedRecordNumber();
    const b = await engineAs("bruna", "aparelho-2");
    await b.replication.import(a.replication.export({}));
    await a.record.commit(decideSamePatient("p2", "p1"));
    await b.record.commit(decideDistinctPatients("p1", "p2"));
    await a.replication.import(b.replication.export(a.replication.vv()));
    mount(a);

    expect(screen.getByText("Prontuário em comum: 0001")).toBeDefined();
    expect(screen.getByText(/Duas pessoas decidiram este par de formas diferentes/)).toBeDefined();
  });

  it("clears a disputed pair when someone decides again, having seen both decisions", async () => {
    const a = await sharedRecordNumber();
    const b = await engineAs("bruna", "aparelho-2");
    await b.replication.import(a.replication.export({}));
    await a.record.commit(decideSamePatient("p2", "p1"));
    await b.record.commit(decideDistinctPatients("p1", "p2"));
    await a.replication.import(b.replication.export(a.replication.vv()));
    mount(a);

    await userEvent.click(screen.getByRole("button", { name: "Crianças diferentes" }));

    await waitFor(() => {
      expect(screen.queryByText("Prontuário em comum: 0001")).toBeNull();
    });
  });
});
