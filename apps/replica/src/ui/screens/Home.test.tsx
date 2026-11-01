import { createEngine, type Divergence, event, memoryStore } from "@multi-class-crdt/engine";
import { changeStatus, createPatient, schemaOncoLight } from "@multi-class-crdt/schema-oncolight";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { EngineTestProvider } from "../../engine-context.js";
import { type SyncState, SyncTestProvider } from "../../sync-context.js";
import { Home } from "./Home.js";

function isoDay(offsetDays: number): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function engine() {
  return createEngine({
    store: memoryStore(),
    schema: schemaOncoLight,
    actor: "ana" as never,
    replica: "a" as never,
  });
}

function show(
  e: Awaited<ReturnType<typeof engine>>,
  sync: SyncState = { status: "not-registered", pendingToPublish: 0 },
) {
  render(
    <MemoryRouter>
      <EngineTestProvider engine={e}>
        <SyncTestProvider state={sync}>
          <Home actorName="Dra. Ana Carolina" />
        </SyncTestProvider>
      </EngineTestProvider>
    </MemoryRouter>,
  );
}

describe("Home", () => {
  it("counts patients in treatment and sessions from the last seven days", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    await e.record.commit(changeStatus("p1", "in_treatment"));
    await e.record.commit(createPatient("p2", { name: "Lucas" }));
    await e.record.commit(changeStatus("p2", "in_treatment"));
    await e.record.commit([
      event({ kind: "session", id: "s1" }, "p1", { date: isoDay(0) }),
      event({ kind: "session", id: "s2" }, "p1", { date: isoDay(-3) }),
      event({ kind: "session", id: "s3" }, "p2", { date: isoDay(-30) }),
    ]);
    show(e);

    const treatment = screen.getByText("Em tratamento").parentElement;
    const week = screen.getByText("Sessões esta semana").parentElement;
    expect(treatment?.textContent).toContain("2");
    expect(week?.textContent).toContain("2");
  });

  it("keeps an unrecognised status out of the treatment count", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    await e.record.commit(changeStatus("p1", "in_treatment"));
    await e.record.commit(createPatient("p2", { name: "Lucas" }));
    await e.record.commit([
      {
        type: "attribute",
        entity: { kind: "patient", id: "p2" },
        scope: "p2",
        field: "status",
        value: "em_cuidados_paliativos",
      } as never,
    ]);
    show(e);

    expect(screen.getByText("Em tratamento").parentElement?.textContent).toContain("1");
    expect(screen.getByText(/situação não reconhecida/i)).toBeDefined();
  });

  it("lists recorded sessions newest first, with the patient they belong to", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    await e.record.commit(createPatient("p2", { name: "Lucas" }));
    await e.record.commit([
      event({ kind: "session", id: "s1" }, "p1", { date: isoDay(-1) }),
      event({ kind: "session", id: "s2" }, "p2", { date: isoDay(0) }),
    ]);
    show(e);

    const names = screen.getAllByRole("link").map((l) => l.textContent ?? "");
    const sessions = names.filter((t) => t.includes("Ana Beatriz") || t.includes("Lucas"));
    expect(sessions[0]).toContain("Lucas");
    expect(sessions[0]).toContain("Hoje");
    expect(sessions[1]).toContain("Ana Beatriz");
    expect(sessions[1]).toContain("Ontem");
  });

  it("says so when nothing has been recorded yet", async () => {
    show(await engine());
    expect(screen.getByText(/Nenhuma sessão registrada ainda/i)).toBeDefined();
  });

  it("does not duplicate the Sobre screen's own card", async () => {
    show(await engine());
    expect(screen.queryByText("Sobre o OncoLight")).toBeNull();
  });

  describe("the way into /sync", () => {
    type ReadyState = Extract<SyncState, { status: "ready" }>;

    function ready(overrides: Partial<ReadyState> = {}): SyncState {
      return {
        status: "ready",
        pendingToPublish: 0,
        divergences: [],
        gaps: {},
        unreadable: 0,
        syncing: false,
        lastError: null,
        syncNow: async () => {},
        erase: async () => ({ ok: true }),
        ...overrides,
      };
    }

    function fakeDivergence(id: string): Divergence {
      return {
        kind: "value",
        entity: { kind: "patient", id: "p1" },
        field: "notes",
        ops: [id as never],
      };
    }

    it("stays visible even when this device never registered with a mediador", async () => {
      show(await engine(), { status: "not-registered", pendingToPublish: 0 });

      const link = screen.getByRole("link", { name: "Sincronização" });
      expect(link.getAttribute("href")).toBe("/sync");
      expect(within(link).queryByText(/^\d+$/)).toBeNull();
    });

    it("shows the icon alone when there is nothing waiting to publish", async () => {
      show(await engine(), ready());

      const link = screen.getByRole("link", { name: "Sincronização" });
      expect(within(link).queryByText(/^\d+$/)).toBeNull();
    });

    it("badges the real count even when this device never registered with a mediador", async () => {
      show(await engine(), { status: "not-registered", pendingToPublish: 7 });

      const link = screen.getByRole("link", {
        name: "Sincronização, 7 operações aguardando envio",
      });
      expect(within(link).getByText("7")).toBeDefined();
    });

    it("badges the count of operations waiting to publish, naming it in the accessible name too", async () => {
      show(await engine(), ready({ pendingToPublish: 3 }));

      const link = screen.getByRole("link", {
        name: "Sincronização, 3 operações aguardando envio",
      });
      expect(within(link).getByText("3")).toBeDefined();
    });

    it("names the singular count in the accessible name", async () => {
      show(await engine(), ready({ pendingToPublish: 1 }));

      const link = screen.getByRole("link", {
        name: "Sincronização, 1 operação aguardando envio",
      });
      expect(within(link).getByText("1")).toBeDefined();
    });

    it("badges unresolved divergences too, naming them in the accessible name", async () => {
      show(
        await engine(),
        ready({ divergences: [fakeDivergence("op-1"), fakeDivergence("op-2")] }),
      );

      const link = screen.getByRole("link", {
        name: "Sincronização, 2 divergências aguardando revisão",
      });
      expect(within(link).getByText("2")).toBeDefined();
    });

    it("names the singular divergence count in the accessible name", async () => {
      show(await engine(), ready({ divergences: [fakeDivergence("op-1")] }));

      const link = screen.getByRole("link", {
        name: "Sincronização, 1 divergência aguardando revisão",
      });
      expect(within(link).getByText("1")).toBeDefined();
    });

    it("names both counts together when a backlog and a divergence coexist", async () => {
      show(await engine(), ready({ pendingToPublish: 4, divergences: [fakeDivergence("op-1")] }));

      // Divergences are named first — they need a human more urgently.
      const link = screen.getByRole("link", {
        name: "Sincronização, 1 divergência aguardando revisão, 4 operações aguardando envio",
      });
      expect(within(link).getByText("1")).toBeDefined();
      expect(within(link).getByText("4")).toBeDefined();
    });

    // A status divergence is already permanently resolved (see schema.ts) — never a human's to review.
    it("does not badge a status divergence, since the record already stands", async () => {
      show(
        await engine(),
        ready({
          divergences: [
            fakeDivergence("op-1"),
            {
              kind: "value",
              entity: { kind: "patient", id: "p1" },
              field: "status",
              ops: ["op-2" as never],
            },
          ],
        }),
      );

      const link = screen.getByRole("link", {
        name: "Sincronização, 1 divergência aguardando revisão",
      });
      expect(within(link).getByText("1")).toBeDefined();
    });

    // The actor registry is infrastructure, not a patient's record — nothing here for a human to review.
    it("does not badge a divergence on the actor entity", async () => {
      show(
        await engine(),
        ready({
          divergences: [
            fakeDivergence("op-1"),
            {
              kind: "value",
              entity: { kind: "actor", id: "actor-1" },
              field: "name",
              ops: ["op-2" as never],
            },
          ],
        }),
      );

      const link = screen.getByRole("link", {
        name: "Sincronização, 1 divergência aguardando revisão",
      });
      expect(within(link).getByText("1")).toBeDefined();
    });

    it("badges a not-registered device's backlog without adding a divergence badge to it", async () => {
      show(await engine(), { status: "not-registered", pendingToPublish: 7 });

      const link = screen.getByRole("link", {
        name: "Sincronização, 7 operações aguardando envio",
      });
      expect(within(link).getAllByText(/^\d+$/)).toHaveLength(1);
      expect(within(link).getByText("7")).toBeDefined();
    });
  });
});
