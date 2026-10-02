import { createEngine, memoryStore } from "@multi-class-crdt/engine";
import {
  patientAudit,
  patientList,
  schemaOncoLight,
  sessionDetail,
  sessionList,
} from "@multi-class-crdt/schema-oncolight";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveVault, sealVault } from "../auth/vault.js";
// Exception to "only engine-context.tsx reaches storage/" — that rule constrains production paths, not a test resetting its own database.
import { deleteDatabase } from "../storage/dexie.js";
import { App } from "../ui/App.js";
import { DEMO_MARKER, seedDemoData } from "./seed.js";

function engine() {
  return createEngine({
    store: memoryStore(),
    schema: schemaOncoLight,
    actor: "ana" as never,
    replica: "aparelho-1" as never,
  });
}

describe("seedDemoData", () => {
  it("seeds through commit, so the state is reachable by a real code path", async () => {
    const e = await engine();
    const commit = vi.spyOn(e.record, "commit");

    await seedDemoData(e.record);

    expect(commit).toHaveBeenCalled();
    const ops = e.replication.export({});
    expect(ops.length).toBeGreaterThan(0);

    // Only commit() stamps id/actor/replica/vv/at in an unbroken per-replica sequence.
    const positions = ops.map((o) => o.vv["aparelho-1"]);
    expect(positions).toEqual(ops.map((_, i) => i + 1));
    expect(ops.every((o) => o.actor === "ana" && o.replica === "aparelho-1")).toBe(true);
    expect(ops.every((o) => typeof o.id === "string" && typeof o.at === "number")).toBe(true);
  });

  it("produces patients whose names are obviously fictional", async () => {
    const e = await engine();
    await seedDemoData(e.record);

    const patients = e.record.select(patientList).get();
    expect(patients.length).toBeGreaterThanOrEqual(3);
    expect(patients.length).toBeLessThanOrEqual(4);
    expect(patients.every((p) => p.name.includes(DEMO_MARKER))).toBe(true);
  });

  it("covers a protocol-only session, a complete session, and one carrying an amendment", async () => {
    const e = await engine();
    await seedDemoData(e.record);

    const patients = e.record.select(patientList).get();
    const details = patients
      .flatMap((p) => e.record.select(sessionList(p.id)).get())
      .map((s) => e.record.select(sessionDetail(s.id)).get())
      .filter((d) => d !== undefined);

    for (const d of details) {
      expect(d.assessments.length + d.applications.length + (d.exam ? 1 : 0)).toBeGreaterThan(0);
    }

    const protocolOnly = details.some(
      (d) => d.applications.length > 0 && d.assessments.length === 0 && !d.exam,
    );
    const complete = details.some(
      (d) => d.assessments.length === 4 && d.applications.length > 0 && d.exam !== undefined,
    );
    expect(protocolOnly).toBe(true);
    expect(complete).toBe(true);

    const auditEntries = patients.flatMap((p) => e.record.select(patientAudit(p.id)).get());
    expect(auditEntries.some((entry) => entry.type === "amendment")).toBe(true);
  });
});

describe("dev/seed route", () => {
  // Low iterations only in tests; production uses 600 thousand.
  const FAST_ITERATIONS = 1_000;
  const PASSWORD = "senha-com-doze-caracteres";

  beforeEach(async () => {
    localStorage.clear();
    await deleteDatabase();
    saveVault(
      await sealVault(
        PASSWORD,
        { actorId: "actor-1", actorName: "Ana", workspaceKey: btoa("w".repeat(32)), epoch: 0 },
        FAST_ITERATIONS,
      ),
    );
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    localStorage.clear();
    // EngineProvider never closes its Dexie connection, so this logs fake-indexeddb's harmless "blocked" notice but still completes.
    await deleteDatabase();
    window.history.pushState({}, "", "/");
  });

  async function loginAndWaitForApp() {
    render(<App />);
    await userEvent.type(screen.getByLabelText("Senha"), PASSWORD);
    await userEvent.click(screen.getByRole("button", { name: "Entrar" }));
  }

  it("is unreachable in a production build", async () => {
    // import.meta.env.DEV is true by default under vitest, so it must be stubbed to match App.tsx's real guard.
    vi.stubEnv("DEV", false);
    window.history.pushState({}, "", "/dev/seed");

    await loginAndWaitForApp();

    await screen.findByText(/^Olá,/);
    expect(screen.queryByRole("heading", { name: "Dados de demonstração" })).toBeNull();
    expect(screen.queryByRole("button", { name: /demonstração/i })).toBeNull();
  });

  it("is reachable in development, which is what makes it usable at all", async () => {
    vi.stubEnv("DEV", true);
    window.history.pushState({}, "", "/dev/seed");

    await loginAndWaitForApp();

    expect(await screen.findByRole("heading", { name: "Dados de demonstração" })).toBeDefined();
  });
});
