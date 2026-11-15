import { amend, createEngine, memoryStore } from "@multi-class-crdt/engine";
import {
  blankApplication,
  blankSessionDraft,
  createPatient,
  recordSession,
  schemaOncoLight,
} from "@multi-class-crdt/schema-oncolight";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineTestProvider } from "../../engine-context.js";
import { PatientRecord } from "./PatientRecord.js";

type Engine = Awaited<ReturnType<typeof createEngine>>;

const share = vi.fn<(data: ShareData) => Promise<void>>();
/** What a download would have handed the browser, in place of jsdom's missing one. */
const saved: { download: string; href: string }[] = [];

beforeEach(() => {
  share.mockReset();
  share.mockResolvedValue(undefined);
  saved.length = 0;
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:prontuario");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push({ download: this.download, href: this.href });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(window.navigator, "canShare");
  Reflect.deleteProperty(window.navigator, "share");
});

/** A phone that can hand a file to another app, which is where a nurse sends it. */
function withShareSheet() {
  Object.defineProperty(window.navigator, "canShare", { value: () => true, configurable: true });
  Object.defineProperty(window.navigator, "share", { value: share, configurable: true });
}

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

/** The export button, once the generator behind it has finished loading. */
function exportButton(): Promise<HTMLElement> {
  return screen.findByRole("button", { name: /Compartilhar PDF|Baixar PDF/ });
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

  it("names the document after the patient, prontuário number included", async () => {
    const e = await engineWith({ name: "Ana Beatriz", diagnosis: "LLA", recordNumber: "0001" });

    mount(e);

    expect(document.title).toBe("Prontuário - Ana Beatriz");
    expect(screen.getByText(/Prontuário 0001/)).toBeDefined();
  });

  it("hands the record to the share sheet as a named PDF, inside the tap", async () => {
    withShareSheet();
    const e = await engineWith({ name: "Ana Beatriz", diagnosis: "LLA", recordNumber: "0001" });
    await sessionOn(e, "2026-10-01", true);

    mount(e);
    const button = await exportButton();
    expect(share).not.toHaveBeenCalled();

    await userEvent.click(button);

    const [shared] = share.mock.calls[0] ?? [];
    const file = shared?.files?.[0];
    expect(file?.name).toBe("Prontuário - Ana Beatriz - 0001.pdf");
    expect(file?.type).toBe("application/pdf");
    expect(file?.size).toBeGreaterThan(1000);
    expect(saved).toEqual([]);
  });

  it("saves the file where the device has no share sheet", async () => {
    const e = await engineWith({ name: "Ana Beatriz", diagnosis: "LLA" });

    mount(e);
    await userEvent.click(await exportButton());

    expect(saved).toEqual([{ download: "Prontuário - Ana Beatriz.pdf", href: "blob:prontuario" }]);
    expect(share).not.toHaveBeenCalled();
  });

  it("saves the file when the share sheet refuses, so the tap is never wasted", async () => {
    withShareSheet();
    share.mockRejectedValue(Object.assign(new Error("not allowed"), { name: "NotAllowedError" }));
    const e = await engineWith({ name: "Ana Beatriz", diagnosis: "LLA" });

    mount(e);
    await userEvent.click(await exportButton());

    expect(saved.map((s) => s.download)).toEqual(["Prontuário - Ana Beatriz.pdf"]);
  });

  it("does nothing further when the nurse closes the share sheet", async () => {
    withShareSheet();
    share.mockRejectedValue(Object.assign(new Error("aborted"), { name: "AbortError" }));
    const e = await engineWith({ name: "Ana Beatriz", diagnosis: "LLA" });

    mount(e);
    await userEvent.click(await exportButton());

    expect(saved).toEqual([]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not repeat the session date as a field under its own heading", async () => {
    const e = await engineWith({ name: "Ana Beatriz", diagnosis: "LLA" });
    await sessionOn(e, "2026-10-01");

    mount(e);

    expect(screen.getByText("Sessão de 01/10/2026")).toBeDefined();
    expect(screen.queryByText("Data")).toBeNull();
  });
});
