import { createEngine, memoryStore } from "@multi-class-crdt/engine";
import {
  amendSession,
  blankSessionDraft,
  createPatient,
  draftFromSession,
  recordSession,
  registerDevice,
  schemaOncoLight,
  sessionDetail,
  updatePatient,
} from "@multi-class-crdt/schema-oncolight";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { describe, expect, it } from "vitest";
import { EngineTestProvider } from "../../engine-context.js";
import { AuditEntry } from "./AuditEntry.js";

async function engine() {
  return createEngine({
    schema: schemaOncoLight,
    store: memoryStore(),
    replica: "aparelho-1" as never,
    actor: "ana" as never,
  });
}

function mount(e: Awaited<ReturnType<typeof engine>>, opId: string) {
  render(
    <MemoryRouter initialEntries={[`/patients/p1/history/${opId}`]}>
      <EngineTestProvider engine={e}>
        <Routes>
          <Route path="/patients/:id/history/:opId" element={<AuditEntry />} />
        </Routes>
      </EngineTestProvider>
    </MemoryRouter>,
  );
}

function opIdForField(e: Awaited<ReturnType<typeof engine>>, field: string, value: string) {
  const op = e.replication
    .export({})
    .find((o) => o.type === "attribute" && o.field === field && o.value === value);
  if (!op) throw new Error(`no operation wrote ${field}=${value}`);
  return op.id;
}

describe("AuditEntry", () => {
  it("shows the value before and after a field was changed", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz", city: "Recife" }));
    await e.record.commit(updatePatient("p1", { city: "Olinda" }));

    mount(e, opIdForField(e, "city", "Olinda"));

    expect(screen.getByText("Antes")).toBeDefined();
    expect(screen.getByText("Recife")).toBeDefined();
    expect(screen.getByText("Depois")).toBeDefined();
    expect(screen.getByText("Olinda")).toBeDefined();
  });

  it("takes the previous value from the write before it, not the newest one", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz", city: "Recife" }));
    await e.record.commit(updatePatient("p1", { city: "Olinda" }));
    await e.record.commit(updatePatient("p1", { city: "Jaboatão" }));

    mount(e, opIdForField(e, "city", "Olinda"));

    expect(screen.getByText("Recife")).toBeDefined();
    expect(screen.queryByText("Jaboatão")).toBeNull();
  });

  it("calls the first value of a field blank, rather than inventing a previous one", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));

    mount(e, opIdForField(e, "name", "Ana Beatriz"));

    expect(screen.getByText("Em branco")).toBeDefined();
  });

  it("names the device and still shows its identifier as detail", async () => {
    const e = await engine();
    await e.record.commit(registerDevice("aparelho-1", "iPhone da Marina"));
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));

    mount(e, opIdForField(e, "name", "Ana Beatriz"));

    expect(screen.getByText("iPhone da Marina")).toBeDefined();
    expect(screen.getByText("aparelho-1")).toBeDefined();
  });

  it("says so when the change is not in this patient's trail", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));

    mount(e, "nao-existe");

    expect(screen.getByText("Alteração não encontrada.")).toBeDefined();
  });
});

describe("AuditEntry, a session's own operations", () => {
  it("links to the session a recorded instrument belongs to", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    const draft = {
      ...blankSessionDraft(),
      header: { ...blankSessionDraft().header, date: "2026-09-01", practitioner: "Marina" },
      lesions: { ...blankSessionDraft().lesions, mucositisGrade: 2 as const },
    };
    await e.record.commit(recordSession("p1", draft));

    const sessionOp = e.replication.export({}).find((o) => o.entity.kind === "session");
    if (!sessionOp) throw new Error("expected a session operation");
    mount(e, sessionOp.id);

    const link = screen.getByRole("link", { name: "Abrir a sessão" });
    expect(link.getAttribute("href")).toBe(`/patients/p1/sessions/${sessionOp.entity.id}`);
  });

  it("names the fields a correction replaced", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    const base = blankSessionDraft();
    const draft = { ...base, header: { ...base.header, date: "2026-09-01" } };
    await e.record.commit(recordSession("p1", draft));

    const sessionId = e.replication.export({}).find((o) => o.entity.kind === "session")?.entity.id;
    if (!sessionId) throw new Error("expected a session");
    const detail = e.record.select(sessionDetail(sessionId)).get();
    if (!detail) throw new Error("expected the session to resolve");
    await e.record.commit(
      amendSession(sessionId, detail, {
        ...draftFromSession(detail),
        header: { ...draftFromSession(detail).header, date: "2026-09-02" },
      }),
    );

    const amendment = e.replication.export({}).find((o) => o.type === "amendment");
    if (!amendment) throw new Error("expected an amendment");
    mount(e, amendment.id);

    expect(screen.getByText("O que foi corrigido")).toBeDefined();
  });
});
