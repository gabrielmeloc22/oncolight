import { createEngine, memoryStore } from "@multi-class-crdt/engine";
import {
  registerDevice,
  revokedDevices,
  schemaOncoLight,
} from "@multi-class-crdt/schema-oncolight";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Vault } from "../../auth/vault.js";
import { EngineTestProvider } from "../../engine-context.js";
import { Devices } from "./Devices.js";

type Engine = Awaited<ReturnType<typeof createEngine>>;

const SELF = "replica-deste-aparelho";
const OTHER = "replica-do-outro";

const vault: Vault = {
  actorId: "ana",
  actorName: "Ana",
  workspaceKey: "Y2hhdmU=",
  epoch: 0,
  mediadorToken: "token-de-teste",
  mediadorUrl: "https://mediador.example",
};

type Call = { url: string; body: unknown };
const calls: Call[] = [];

/** Answers the two endpoints this screen talks to; `revokeStatus` fails the write. */
function stubMediador({ revokeStatus = 200, listFails = false } = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: { body?: string }) => {
      const url = String(input);
      calls.push({ url, body: init?.body ? JSON.parse(init.body) : undefined });
      if (url.endsWith("/replicas")) {
        if (listFails) throw new TypeError("offline");
        return new Response(
          JSON.stringify([
            { replicaId: SELF, createdAt: Date.parse("2026-10-01") },
            { replicaId: OTHER, createdAt: Date.parse("2026-10-05") },
          ]),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: revokeStatus === 200 }), { status: revokeStatus });
    }),
  );
}

beforeEach(() => {
  calls.length = 0;
  localStorage.setItem("oncolight.replica.id", SELF);
  stubMediador();
});

async function mount(): Promise<Engine> {
  const e = await createEngine({
    store: memoryStore(),
    schema: schemaOncoLight,
    actor: "ana" as never,
    replica: SELF as never,
  });
  await e.record.commit(registerDevice(SELF, "iPhone da Ana"));
  await e.record.commit(registerDevice(OTHER, "iPad da recepção"));

  render(
    <MemoryRouter>
      <EngineTestProvider engine={e}>
        <Devices vault={vault} />
      </EngineTestProvider>
    </MemoryRouter>,
  );
  return e;
}

async function openConfirmation() {
  await userEvent.click(await screen.findByRole("button", { name: "Remover acesso" }));
}

describe("Devices", () => {
  it("names each device the way its owner named it, never by its raw id", async () => {
    await mount();

    expect(await screen.findByText(/iPhone da Ana/)).toBeDefined();
    expect(screen.getByText("iPad da recepção")).toBeDefined();
    expect(screen.queryByText(OTHER)).toBeNull();
  });

  it("never offers to remove this device's own access", async () => {
    await mount();
    await screen.findByText(/iPhone da Ana/);

    // Revoking yourself is leaving the workspace, and the one way to strand the team.
    expect(screen.getAllByRole("button", { name: "Remover acesso" })).toHaveLength(1);
    expect(screen.getByText(/este aparelho/)).toBeDefined();
  });

  it("will not remove access without a reason on the record", async () => {
    await mount();
    await openConfirmation();

    const confirm = screen.getAllByRole("button", { name: "Remover acesso" })[0];
    expect(confirm).toBeDefined();
    expect((confirm as HTMLButtonElement).disabled).toBe(true);

    await userEvent.type(screen.getByLabelText("Motivo"), "Aparelho perdido no hospital.");

    expect((confirm as HTMLButtonElement).disabled).toBe(false);
  });

  it("records the revocation in the log once the mediador has withdrawn access", async () => {
    const e = await mount();
    await openConfirmation();
    await userEvent.type(screen.getByLabelText("Motivo"), "Aparelho perdido no hospital.");
    await userEvent.click(screen.getAllByRole("button", { name: "Remover acesso" })[0] as Element);

    await waitFor(() => {
      expect(e.record.select(revokedDevices()).get().get(OTHER)?.reason).toBe(
        "Aparelho perdido no hospital.",
      );
    });
    expect(calls.map((c) => c.url)).toContain("https://mediador.example/revocations");
    expect(calls.at(-1)?.body).toEqual({ replicaId: OTHER });
    expect(await screen.findByText("Acesso removido")).toBeDefined();
  });

  it("records nothing when the mediador refuses, so the log never claims a revocation that did not happen", async () => {
    stubMediador({ revokeStatus: 500 });
    const e = await mount();
    await openConfirmation();
    await userEvent.type(screen.getByLabelText("Motivo"), "Aparelho perdido no hospital.");
    await userEvent.click(screen.getAllByRole("button", { name: "Remover acesso" })[0] as Element);

    expect(await screen.findByText(/Não foi possível remover o acesso/)).toBeDefined();
    expect(e.record.select(revokedDevices()).get().has(OTHER)).toBe(false);
  });

  it("falls back to the log's own list when the mediador is unreachable, and says the list may be short", async () => {
    stubMediador({ listFails: true });
    await mount();

    // A device can hold a token without ever publishing its name, so offline this
    // list cannot claim to be everyone.
    expect(await screen.findByText(/Sem conexão com o mediador/)).toBeDefined();
    expect(screen.getByText("iPad da recepção")).toBeDefined();
  });
});
