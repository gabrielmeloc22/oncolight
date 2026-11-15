import { amend, createEngine, memoryStore } from "@multi-class-crdt/engine";
import {
  blankApplication,
  blankSessionDraft,
  createPatient,
  recordSession,
  schemaOncoLight,
} from "@multi-class-crdt/schema-oncolight";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EngineTestProvider } from "../../engine-context.js";
import { PatientRecord } from "./PatientRecord.js";

type Engine = Awaited<ReturnType<typeof createEngine>>;

// jsdom has no print; stubbed everywhere so opening the screen stays quiet.
const print = vi.fn();

beforeEach(() => {
  print.mockClear();
  vi.stubGlobal("print", print);
});

async function engineWith(fields: Record<string, string>): Promise<Engine> {
  const e = await createEngine({
    store: memoryStore(),
    schema: schemaOncoLight,
    actor: "ana" as never,
    replica: "a" as never,
  });
  await e.record.commit(createPatient("p1", fields));
  return e;
}

async function sessionOn(e: Engine, date: string, withApplication = false): Promise<void> {
  const base = blankSessionDraft();
  await e.record.commit(
    recordSession("p1", {
      ...base,
      header: { ...base.header, date },
      applications: withApplication
        ? ([{ ...blankApplication("Palato duro"), points: 4 }] as typeof base.applications)
        : base.applications,
    }),
  );
}

function mount(e: Engine) {
  render(
    <MemoryRouter initialEntries={["/patients/p1/print"]}>
      <EngineTestProvider engine={e}>
        <Routes>
          <Route path="/patients/:id/print" element={<PatientRecord />} />
        </Routes>
      </EngineTestProvider>
    </MemoryRouter>,
  );
}

describe("PatientRecord", () => {
  it("carries every session, not only the few the profile lists", async () => {
    const e = await engineWith({ name: "Ana Beatriz", diagnosis: "LLA" });
    const dates = [
      "2026-10-01",
      "2026-10-08",
      "2026-10-15",
      "2026-10-22",
      "2026-10-29",
      "2026-11-05",
    ];
    for (const date of dates) await sessionOn(e, date);

    mount(e);

    // The profile caps its list at five; an export that did the same would be wrong.
    expect(dates.length).toBeGreaterThan(5);
    for (const date of dates) {
      const [y, m, d] = date.split("-");
      expect(screen.getByText(`Sessão de ${d}/${m}/${y}`)).toBeDefined();
    }
    expect(screen.getByText(`Sessões de laserterapia (${dates.length})`)).toBeDefined();
  });

  it("omits a withdrawn entry, which stands in the history rather than the record", async () => {
    const e = await engineWith({ name: "Ana Beatriz", diagnosis: "LLA" });
    await sessionOn(e, "2026-10-01", true);
    const application = e.replication.export({}).find((o) => o.entity.kind === "application");
    if (!application) throw new Error("expected an application operation");
    await e.record.commit([
      amend(application.entity, "p1", application.id, {
        retracts: { reason: "Aplicação retirada na correção da sessão." },
      }),
    ]);

    mount(e);

    // `eventsOf` omits a retracted event, so the export carries the record as it
    // stands. The withdrawal itself is readable on the patient's history screen.
    expect(screen.queryByText("Palato duro")).toBeNull();
    expect(screen.getByText("Sessão de 01/10/2026")).toBeDefined();
  });

  it("writes a date the way a Brazilian document reads it, not as stored", async () => {
    const e = await engineWith({
      name: "Ana Beatriz",
      diagnosis: "LLA",
      birthDate: "2015-04-02",
    });

    mount(e);

    expect(screen.getByText("02/04/2015")).toBeDefined();
    expect(screen.queryByText("2015-04-02")).toBeNull();
  });

  it("leaves out a field nobody filled, so the export is not a page of empty labels", async () => {
    const e = await engineWith({ name: "Ana Beatriz", diagnosis: "LLA" });

    mount(e);

    expect(screen.getByText("Diagnóstico")).toBeDefined();
    expect(screen.queryByText("Município de residência")).toBeNull();
  });

  it("prints on open and names the file after the patient", async () => {
    const e = await engineWith({ name: "Ana Beatriz", diagnosis: "LLA", recordNumber: "0001" });

    mount(e);

    expect(print).toHaveBeenCalledTimes(1);
    expect(document.title).toBe("Prontuário - Ana Beatriz");
    expect(screen.getByText(/Prontuário 0001/)).toBeDefined();
  });
});
