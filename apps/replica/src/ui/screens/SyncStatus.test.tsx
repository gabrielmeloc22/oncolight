import { createEngine, memoryStore } from "@multi-class-crdt/engine";
import { createPatient, schemaOncoLight } from "@multi-class-crdt/schema-oncolight";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Vault } from "../../auth/vault.js";
import { EngineTestProvider } from "../../engine-context.js";
import { commitWithKeys, cryptoDeps } from "../../keys/workspace-keys.js";
import { deleteCursorDatabase } from "../../storage/cursors.js";
import { SyncProvider, type SyncState, SyncTestProvider } from "../../sync-context.js";
import { SyncStatus } from "./SyncStatus.js";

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
    syncNow: vi.fn().mockResolvedValue(undefined),
    erase: async () => ({ ok: true }),
    ...overrides,
  };
}

function mount(state: SyncState) {
  render(
    <MemoryRouter>
      <SyncTestProvider state={state}>
        <SyncStatus />
      </SyncTestProvider>
    </MemoryRouter>,
  );
}

describe("SyncStatus", () => {
  it("shows what is waiting to be published", () => {
    mount(ready({ pendingToPublish: 3 }));

    expect(screen.getByText("3 operações aguardando envio.")).toBeDefined();
  });

  it("shows gaps as operations known to exist and not received", () => {
    mount(ready({ gaps: { "aparelho-2": 4 } }));

    expect(
      screen.getByText("Aparelho aparelho-2: 4 operações conhecidas, ainda não recebidas."),
    ).toBeDefined();
  });

  it("shows divergences awaiting human judgement", () => {
    mount(
      ready({
        divergences: [
          {
            kind: "value",
            entity: { kind: "patient", id: "p1" },
            field: "name",
            ops: ["op-1" as never, "op-2" as never],
          },
        ],
      }),
    );

    expect(screen.getByText("1 divergência aguardando revisão humana.")).toBeDefined();
  });

  it("links the count to the review screen, instead of leaving it a dead sentence", () => {
    mount(ready());

    const link = screen.getByRole("link", { name: "Revisar divergências" });
    expect(link.getAttribute("href")).toBe("/sync/divergences");
  });

  it("links to the admission screen for adding another device", () => {
    mount(ready());

    const link = screen.getByRole("link", { name: "Adicionar aparelho" });
    expect(link.getAttribute("href")).toBe("/devices/add");
  });

  it("shows how many pulled rows could not be read, as its own count", () => {
    mount(ready({ unreadable: 2 }));

    expect(screen.getByText("2 operações recebidas não puderam ser lidas.")).toBeDefined();
  });

  it("says none were unreadable when the count is zero", () => {
    mount(ready({ unreadable: 0 }));

    expect(screen.getByText("Nenhuma operação recebida ficou ilegível.")).toBeDefined();
  });

  // gaps depends on the network having answered once; pendingToPublish and divergences are live local facts either way.
  it("marks gaps as unchecked before any pull has completed, without hiding local facts", () => {
    mount(ready({ pendingToPublish: 3, divergences: [], gaps: null }));

    expect(
      screen.getByText("Não foi possível verificar o que falta receber nesta tentativa."),
    ).toBeDefined();
    expect(screen.getByText("3 operações aguardando envio.")).toBeDefined();
  });

  it("explains a device that never registered, and what it costs, instead of understating it", () => {
    mount({ status: "not-registered", pendingToPublish: 5 });

    expect(
      screen.getByText(
        "Este aparelho ainda não está registrado no mediador. Os registros feitos aqui " +
          "continuam guardados neste aparelho e não são enviados a nenhum outro lugar até que " +
          "o registro seja concluído. Se este era o único aparelho registrado, peça a quem " +
          "administra a infraestrutura do OncoLight para reabrir o cadastro no mediador, e " +
          "registre este aparelho novamente.",
      ),
    ).toBeDefined();
    expect(screen.getByText("5 operações aguardando envio.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Sincronizar agora" })).toBeNull();
  });

  it("lets the person trigger a sync manually, alongside the automatic triggers", async () => {
    const syncNow = vi.fn().mockResolvedValue(undefined);
    mount(ready({ syncNow }));

    await userEvent.click(screen.getByRole("button", { name: "Sincronizar agora" }));

    expect(syncNow).toHaveBeenCalledTimes(1);
  });

  it("disables the manual control while a sync is already running", () => {
    mount(ready({ syncing: true }));

    expect(screen.getByRole("button", { name: "Sincronizando..." }).hasAttribute("disabled")).toBe(
      true,
    );
  });

  it("reports the last sync failure without hiding what is still known", () => {
    mount(
      ready({
        pendingToPublish: 2,
        lastError:
          "O mediador respondeu com erro. Nada foi perdido; a próxima tentativa envia de novo.",
      }),
    );

    expect(
      screen.getByText(
        "O mediador respondeu com erro. Nada foi perdido; a próxima tentativa envia de novo.",
      ),
    ).toBeDefined();
    expect(screen.getByText("2 operações aguardando envio.")).toBeDefined();
  });

  describe("every remaining branch of copy, pinned so the file-header comment is true", () => {
    it("the singular count waiting to be published", () => {
      mount(ready({ pendingToPublish: 1 }));
      expect(screen.getByText("1 operação aguardando envio.")).toBeDefined();
    });

    it("nothing waiting to be published", () => {
      mount(ready({ pendingToPublish: 0 }));
      expect(screen.getByText("Nada aguardando envio.")).toBeDefined();
    });

    it("the singular gap, one operation known and not received", () => {
      mount(ready({ gaps: { "aparelho-2": 1 } }));
      expect(
        screen.getByText("Aparelho aparelho-2: 1 operação conhecida, ainda não recebida."),
      ).toBeDefined();
    });

    it("no gaps at all, checked and confirmed empty", () => {
      mount(ready({ gaps: {} }));
      expect(screen.getByText("Nada pendente de outros aparelhos.")).toBeDefined();
    });

    it("no divergences awaiting review", () => {
      mount(ready({ divergences: [] }));
      expect(screen.getByText("Nenhuma divergência aguardando revisão.")).toBeDefined();
    });

    it("more than one divergence awaiting review", () => {
      mount(
        ready({
          divergences: [
            {
              kind: "value",
              entity: { kind: "patient", id: "p1" },
              field: "name",
              ops: ["op-1" as never],
            },
            {
              kind: "value",
              entity: { kind: "patient", id: "p1" },
              field: "diagnosis",
              ops: ["op-2" as never],
            },
          ],
        }),
      );
      expect(screen.getByText("2 divergências aguardando revisão humana.")).toBeDefined();
    });

    // A status divergence is already permanently resolved (see schema.ts) — never a human's to review.
    it("does not count a status divergence, since the record already stands", () => {
      mount(
        ready({
          divergences: [
            {
              kind: "value",
              entity: { kind: "patient", id: "p1" },
              field: "name",
              ops: ["op-1" as never],
            },
            {
              kind: "value",
              entity: { kind: "patient", id: "p1" },
              field: "status",
              ops: ["op-2" as never],
            },
          ],
        }),
      );
      expect(screen.getByText("1 divergência aguardando revisão humana.")).toBeDefined();
    });

    // The actor registry is infrastructure, not a patient's record — nothing here for a human to review.
    it("does not count a divergence on the actor entity", () => {
      mount(
        ready({
          divergences: [
            {
              kind: "value",
              entity: { kind: "patient", id: "p1" },
              field: "name",
              ops: ["op-1" as never],
            },
            {
              kind: "value",
              entity: { kind: "actor", id: "actor-1" },
              field: "name",
              ops: ["op-2" as never],
            },
          ],
        }),
      );
      expect(screen.getByText("1 divergência aguardando revisão humana.")).toBeDefined();
    });

    it("the section headings", () => {
      mount(ready());
      expect(screen.getByRole("heading", { name: "Aguardando envio" })).toBeDefined();
      expect(screen.getByRole("heading", { name: "Aguardando recebimento" })).toBeDefined();
      expect(screen.getByRole("heading", { name: "Divergências" })).toBeDefined();
      expect(screen.getByRole("heading", { name: "Aparelhos" })).toBeDefined();
    });
  });
});

// Mounts the real database — an exempted case in .dependency-cruiser.cjs.
describe("SyncStatus, wired to a real provider", () => {
  const WORKSPACE_KEY = btoa("w".repeat(32));
  const VAULT: Vault = {
    actorId: "ana",
    actorName: "Ana",
    workspaceKey: WORKSPACE_KEY,
    epoch: 0,
    mediadorToken: "tok-123",
  };

  beforeEach(async () => {
    await deleteCursorDatabase();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reflects a newly committed operation immediately, without waiting for any sync", async () => {
    const e = await createEngine({
      store: memoryStore(),
      schema: schemaOncoLight,
      actor: "ana" as never,
      replica: "aparelho-1" as never,
    });
    // A fresh Response per call — fetch() can't reuse an already-read body.
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(new Response("[]", { status: 200 })));
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MemoryRouter>
        <EngineTestProvider engine={e}>
          <SyncProvider vault={VAULT}>
            <SyncStatus />
          </SyncProvider>
        </EngineTestProvider>
      </MemoryRouter>,
    );

    await screen.findByText("Nada aguardando envio.");
    const callsRightAfterMount = fetchMock.mock.calls.length;

    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));

    await screen.findByText("1 operação aguardando envio.");
    expect(fetchMock.mock.calls.length).toBe(callsRightAfterMount);
  });

  it("the manual control really publishes, not just calls a prop named syncNow", async () => {
    const e = await createEngine({
      store: memoryStore(),
      schema: schemaOncoLight,
      actor: "ana" as never,
      replica: "aparelho-1" as never,
    });
    await commitWithKeys(e, WORKSPACE_KEY, createPatient("p1", { name: "Ana Beatriz" }));

    // A fresh Response per call — fetch() can't reuse an already-read body.
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(new Response("[]", { status: 200 })));
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MemoryRouter>
        <EngineTestProvider engine={e}>
          <SyncProvider vault={VAULT}>
            <SyncStatus />
          </SyncProvider>
        </EngineTestProvider>
      </MemoryRouter>,
    );

    await screen.findByText("Nada aguardando envio.");
    const syncButton = await screen.findByRole("button", { name: "Sincronizar agora" });
    await commitWithKeys(e, WORKSPACE_KEY, createPatient("p1", { name: "Ana Carolina" }));
    fetchMock.mockClear();

    await userEvent.click(syncButton);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const publishCall = fetchMock.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === "POST",
    ) as [string, RequestInit] | undefined;
    expect(publishCall).toBeDefined();
    expect(publishCall?.[0]).toBe("http://localhost:3000/log");
    await screen.findByText("Nada aguardando envio.");
  });

  it("shows a real divergence pulled through the mediador, and keeps showing it after an empty pull", async () => {
    const a = await createEngine({
      store: memoryStore(),
      schema: schemaOncoLight,
      actor: "ana" as never,
      replica: "aparelho-1" as never,
    });
    await commitWithKeys(a, WORKSPACE_KEY, createPatient("p1", { name: "Ana" }));

    const b = await createEngine({
      store: memoryStore(),
      schema: schemaOncoLight,
      actor: "bruna" as never,
      replica: "aparelho-2" as never,
    });
    // b adopts a's key for p1 before writing — one key per scope, as production
    // requires once a patient exists anywhere, not two independently minted ones.
    await b.replication.import(
      a.replication.export({}).filter((o) => o.entity.kind === "patientKey"),
    );
    await commitWithKeys(b, WORKSPACE_KEY, createPatient("p1", { name: "Beatriz" }));
    const bOwnOps = b.replication.export({}).filter((o) => o.replica === "aparelho-2");
    const { seal: sealForB } = cryptoDeps(b.replication, WORKSPACE_KEY, 0);
    const bRows = await Promise.all(
      bOwnOps.map(async (op, i) => ({ mark: i + 1, payload: await sealForB(op) })),
    );

    let getCalls = 0;
    const fetchMock = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return Promise.resolve(new Response("ok", { status: 200 }));
      getCalls += 1;
      const rows = getCalls === 1 ? bRows : [];
      return Promise.resolve(new Response(JSON.stringify(rows), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MemoryRouter>
        <EngineTestProvider engine={a}>
          <SyncProvider vault={VAULT}>
            <SyncStatus />
          </SyncProvider>
        </EngineTestProvider>
      </MemoryRouter>,
    );

    await screen.findByText("1 divergência aguardando revisão humana.");
    const syncButton = await screen.findByRole("button", { name: "Sincronizar agora" });
    const callsAfterFirstSync = fetchMock.mock.calls.length;

    await userEvent.click(syncButton);
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(callsAfterFirstSync));

    expect(screen.getByText("1 divergência aguardando revisão humana.")).toBeDefined();
  });
});
