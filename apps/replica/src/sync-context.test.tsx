import { createEngine, event, memoryStore } from "@multi-class-crdt/engine";
import { createPatient, registerActor, schemaOncoLight } from "@multi-class-crdt/schema-oncolight";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Vault } from "./auth/vault.js";
import { getBlob, putBlob } from "./drafts/store.js";
import { EngineTestProvider } from "./engine-context.js";
import { commitWithKeys, cryptoDeps } from "./keys/workspace-keys.js";
import { deleteCursorDatabase, dexieCursorStore } from "./storage/cursors.js";
import {
  isActionableDivergence,
  SyncProvider,
  type SyncState,
  useSyncState,
} from "./sync-context.js";

vi.mock("./storage/cursors.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./storage/cursors.js")>();
  return { ...actual, dexieCursorStore: vi.fn(actual.dexieCursorStore) };
});

type Engine = Awaited<ReturnType<typeof createEngine>>;

const WORKSPACE_KEY = btoa("w".repeat(32));

// Mirrors what engine-context.tsx wraps commit with, so a committed patient
// always carries the content key its own sealing later needs.
async function engine(): Promise<Engine> {
  const e = await createEngine({
    store: memoryStore(),
    schema: schemaOncoLight,
    actor: "ana" as never,
    replica: "aparelho-1" as never,
  });
  return {
    ...e,
    record: { ...e.record, commit: (drafts) => commitWithKeys(e, WORKSPACE_KEY, drafts) },
  };
}

const VAULT: Vault = {
  actorId: "ana",
  actorName: "Ana",
  workspaceKey: WORKSPACE_KEY,
  epoch: 0,
};

const onRevoked = vi.fn();

function withProviders(e: Engine, vault: Vault) {
  return ({ children }: { children: React.ReactNode }) => (
    <EngineTestProvider engine={e}>
      <SyncProvider vault={vault} onRevoked={onRevoked}>
        {children}
      </SyncProvider>
    </EngineTestProvider>
  );
}

// Fresh Response per call — a shared body can't be .json()-read twice, which a second sync cycle does.
function stubFetchOk(): ReturnType<typeof vi.fn> {
  const fetchMock = vi
    .fn()
    .mockImplementation(() => Promise.resolve(new Response("[]", { status: 200 })));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** One sync cycle issues a log pull and an erasure pull; this counts the log pulls alone. */
function logPulls(fetchMock: ReturnType<typeof vi.fn>): number {
  return fetchMock.mock.calls.filter(
    ([url, init]) =>
      !String(url).includes("/erasures") && (init as RequestInit | undefined)?.method !== "POST",
  ).length;
}

function readyState(vault: Vault) {
  return { ...vault, mediadorToken: "tok-123" };
}

async function settle(result: { current: SyncState }) {
  await waitFor(() => {
    if (result.current.status !== "ready") throw new Error("expected ready");
    expect(result.current.syncing).toBe(false);
  });
}

describe("sync-context", () => {
  beforeEach(async () => {
    onRevoked.mockClear();
    await deleteCursorDatabase();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("exposes 'not registered' when the vault carries no token", async () => {
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(await engine(), VAULT),
    });

    expect(result.current).toEqual({ status: "not-registered", pendingToPublish: 0 });
  });

  it("reports the real local backlog even when the vault carries no token", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));

    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(e, VAULT),
    });

    // 2, not 1: minting the patient's content key is part of that same commit.
    expect(result.current).toEqual({ status: "not-registered", pendingToPublish: 2 });
  });

  it("never calls fetch automatically without a token, not even on focus or online", async () => {
    const fetchMock = stubFetchOk();
    renderHook(() => useSyncState(), { wrapper: withProviders(await engine(), VAULT) });

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("online"));
      await Promise.resolve();
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("builds the exchange and syncs automatically once the vault carries a token", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));

    const fetchMock = stubFetchOk();
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(e, readyState(VAULT)),
    });

    expect(result.current.status).toBe("ready");
    if (result.current.status !== "ready") throw new Error("unreachable");

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/log");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok-123");
  });

  it("syncs at the mediador this device joined by code at, not this build's own configured one", async () => {
    const e = await engine();
    const fetchMock = stubFetchOk();
    const vault = {
      ...readyState(VAULT),
      mediadorUrl: "https://mediador-de-outro-aparelho.example",
    };

    renderHook(() => useSyncState(), { wrapper: withProviders(e, vault) });

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://mediador-de-outro-aparelho.example/log?since=0");
  });

  it("seals the wire for real: a recognisable name never appears, and a different workspace key cannot open any row", async () => {
    const e = await engine();
    // Long and specific: a short id like "p1" can appear in random ciphertext by pure chance.
    await e.record.commit(
      createPatient("paciente-00142-confidencial", { name: "Zuleica Montenegro-Takahashi" }),
    );

    const fetchMock = stubFetchOk();
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(e, readyState(VAULT)),
    });
    await settle(result);

    const publishCall = fetchMock.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === "POST",
    ) as [string, RequestInit];
    const rawBody = publishCall[1].body as string;

    // Grepping for plaintext only proves the bytes are encoded, not encrypted —
    // a base64-and-nothing-else "seal" would also pass this. The wrong-key
    // check below is what a merely-encoded payload cannot survive.
    expect(rawBody).not.toContain("Zuleica");
    expect(rawBody).not.toContain("Montenegro");
    expect(rawBody).not.toContain("paciente-00142-confidencial");

    const rows = JSON.parse(rawBody) as { opId: string; payload: string }[];
    const { open: openUnderWrongKey } = cryptoDeps(e.replication, btoa("z".repeat(32)), 0);
    for (const row of rows) {
      expect(await openUnderWrongKey(row.payload)).toEqual({ unreadable: true });
    }
  });

  it("computes what is left to publish and what came back from a completed sync", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));

    stubFetchOk();
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(e, readyState(VAULT)),
    });

    await settle(result);
    if (result.current.status !== "ready") throw new Error("unreachable");

    expect(result.current.pendingToPublish).toBe(0);
    expect(result.current.divergences).toEqual([]);
    expect(result.current.gaps).toEqual({});
    expect(result.current.unreadable).toBe(0);
    expect(result.current.lastError).toBeNull();
  });

  it("accumulates unreadable rows across sync cycles, since a skipped row is never seen again", async () => {
    const e = await engine();
    let getCalls = 0;
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "POST") return Promise.resolve(new Response("ok", { status: 200 }));
      // The erasure drain is a GET too; this test counts only log pages.
      if (String(url).includes("/erasures"))
        return Promise.resolve(new Response("[]", { status: 200 }));
      getCalls += 1;
      if (getCalls === 1 || getCalls === 3) {
        return Promise.resolve(
          new Response(JSON.stringify([{ mark: getCalls, payload: "not valid json at all" }]), {
            status: 200,
          }),
        );
      }
      return Promise.resolve(new Response("[]", { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(e, readyState(VAULT)),
    });

    await settle(result);
    if (result.current.status !== "ready") throw new Error("unreachable");
    expect(result.current.unreadable).toBe(1);

    const { syncNow } = result.current;
    await act(async () => {
      await syncNow();
    });
    await settle(result);
    if (result.current.status !== "ready") throw new Error("unreachable");
    expect(result.current.unreadable).toBe(2);
  });

  it("still reports rows skipped by a drain that then failed on a later page", async () => {
    const e = await engine();
    let getCalls = 0;
    const fetchMock = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return Promise.resolve(new Response("ok", { status: 200 }));
      getCalls += 1;
      if (getCalls === 1) {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              { mark: 1, payload: "not valid json at all" },
              { mark: 2, payload: "nor is this" },
            ]),
            { status: 200 },
          ),
        );
      }
      return Promise.reject(new TypeError("Failed to fetch"));
    });
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(e, readyState(VAULT)),
    });

    await settle(result);
    if (result.current.status !== "ready") throw new Error("unreachable");

    expect(result.current.unreadable).toBe(2);
    expect(result.current.lastError).toBe(
      "Sem conexão agora. O que você registrou está guardado aqui e vai na próxima tentativa.",
    );
  });

  it("keeps reporting the true backlog when publishing fails, instead of hiding it", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));

    const fetchMock = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(e, readyState(VAULT)),
    });

    await settle(result);
    if (result.current.status !== "ready") throw new Error("unreachable");

    expect(result.current.pendingToPublish).toBe(2);
    expect(result.current.lastError).toBe(
      "Sem conexão agora. O que você registrou está guardado aqui e vai na próxima tentativa.",
    );
    expect(result.current.gaps).toBeNull();
  });

  it("recovers after cursors.read() rejects mid-cycle, instead of wedging sync forever", async () => {
    const DEFAULT_CURSOR = { lastPublishedVV: {}, lastMark: 0 };
    const write = vi.fn().mockResolvedValue(undefined);
    const read = vi
      .fn()
      .mockResolvedValueOnce(DEFAULT_CURSOR)
      .mockResolvedValueOnce(DEFAULT_CURSOR)
      .mockResolvedValueOnce(DEFAULT_CURSOR)
      .mockRejectedValueOnce(
        new Error("DatabaseClosedError: another connection wants to delete database"),
      )
      .mockResolvedValue(DEFAULT_CURSOR);
    vi.mocked(dexieCursorStore).mockReturnValueOnce({ read, write });

    const fetchMock = stubFetchOk();
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(await engine(), readyState(VAULT)),
    });

    await settle(result);
    if (result.current.status !== "ready") throw new Error("unreachable");
    expect(result.current.syncing).toBe(false);
    expect(result.current.lastError).toBe(
      "A sincronização não terminou desta vez. O que você registrou continua guardado aqui.",
    );

    const { syncNow } = result.current;
    fetchMock.mockClear();
    await act(async () => {
      await syncNow();
    });
    await settle(result);

    expect(fetchMock).toHaveBeenCalled();
    if (result.current.status !== "ready") throw new Error("unreachable");
    expect(result.current.lastError).toBeNull();
  });

  it("keeps reporting gaps as unknown, never as a confirmed empty, after a pull that never succeeded once", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(await engine(), readyState(VAULT)),
    });

    await settle(result);
    if (result.current.status !== "ready") throw new Error("unreachable");

    expect(result.current.gaps).toBeNull();
  });

  describe("a device the team withdrew", () => {
    it("is reported once the mediador refuses it, which is the only failure acted on", async () => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("nope", { status: 403 })));
      const { result } = renderHook(() => useSyncState(), {
        wrapper: withProviders(await engine(), readyState(VAULT)),
      });

      await settle(result);

      expect(onRevoked).toHaveBeenCalled();
    });

    it("is not what an unknown token means, so a 401 clears nothing", async () => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("nope", { status: 401 })));
      const { result } = renderHook(() => useSyncState(), {
        wrapper: withProviders(await engine(), readyState(VAULT)),
      });

      await settle(result);

      // The day the mediador's own database was replaced, every device saw a 401.
      expect(onRevoked).not.toHaveBeenCalled();
    });

    it("says nothing about the failed sync, since the screen is already going away", async () => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("nope", { status: 403 })));
      const { result } = renderHook(() => useSyncState(), {
        wrapper: withProviders(await engine(), readyState(VAULT)),
      });

      await settle(result);
      if (result.current.status !== "ready") throw new Error("unreachable");

      expect(result.current.lastError).toBeNull();
    });
  });

  describe("maps a sync failure to reassuring pt-BR copy, never the raw English message", () => {
    it("a network-level failure (fetch itself rejects, no HTTP response at all)", async () => {
      const fetchMock = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
      vi.stubGlobal("fetch", fetchMock);
      const { result } = renderHook(() => useSyncState(), {
        wrapper: withProviders(await engine(), readyState(VAULT)),
      });

      await settle(result);
      if (result.current.status !== "ready") throw new Error("unreachable");
      expect(result.current.lastError).toBe(
        "Sem conexão agora. O que você registrou está guardado aqui e vai na próxima tentativa.",
      );
    });

    it("a 401 response — the mediador does not accept this device's token", async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response("nope", { status: 401 }));
      vi.stubGlobal("fetch", fetchMock);
      const { result } = renderHook(() => useSyncState(), {
        wrapper: withProviders(await engine(), readyState(VAULT)),
      });

      await settle(result);
      if (result.current.status !== "ready") throw new Error("unreachable");
      expect(result.current.lastError).toBe(
        "Este aparelho não está mais liberado para sincronizar. Fale com quem cuida do OncoLight na equipe.",
      );
    });

    it("any 5xx response — the mediador itself failed", async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response("oops", { status: 503 }));
      vi.stubGlobal("fetch", fetchMock);
      const { result } = renderHook(() => useSyncState(), {
        wrapper: withProviders(await engine(), readyState(VAULT)),
      });

      await settle(result);
      if (result.current.status !== "ready") throw new Error("unreachable");
      expect(result.current.lastError).toBe(
        "Algo deu errado no envio. Nada se perdeu, e a próxima tentativa envia tudo de novo.",
      );
    });

    it("anything else — a generic reassurance, still in pt-BR", async () => {
      const fetchMock = vi.fn().mockRejectedValue(new SyntaxError("Unexpected token"));
      vi.stubGlobal("fetch", fetchMock);
      const { result } = renderHook(() => useSyncState(), {
        wrapper: withProviders(await engine(), readyState(VAULT)),
      });

      await settle(result);
      if (result.current.status !== "ready") throw new Error("unreachable");
      expect(result.current.lastError).toBe(
        "A sincronização não terminou desta vez. O que você registrou continua guardado aqui.",
      );
    });
  });

  it("updates pendingToPublish the moment a new operation is committed, without any sync running", async () => {
    const e = await engine();
    stubFetchOk();
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(e, readyState(VAULT)),
    });

    await settle(result);
    if (result.current.status !== "ready") throw new Error("unreachable");
    expect(result.current.pendingToPublish).toBe(0);

    await act(async () => {
      await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    });

    // 2: the clinical write and the content key it needed, minted in the same commit.
    expect(result.current.pendingToPublish).toBe(2);
  });

  it("updates divergences the moment the log changes, without depending on the last pull's delta", async () => {
    const a = await engine();
    stubFetchOk();
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(a, readyState(VAULT)),
    });

    await settle(result);
    if (result.current.status !== "ready") throw new Error("unreachable");
    expect(result.current.divergences).toEqual([]);

    const b = await createEngine({
      store: memoryStore(),
      schema: schemaOncoLight,
      actor: "bruna" as never,
      replica: "aparelho-2" as never,
    });
    await b.record.commit(createPatient("p1", { name: "Beatriz" }));
    await a.record.commit(createPatient("p1", { name: "Ana Beatriz" }));

    await act(async () => {
      await a.replication.import(b.replication.export({}));
    });

    expect(result.current.divergences).toHaveLength(1);
  });

  it("flags a real divergence when two devices register the same actor before syncing, for isActionableDivergence to filter", async () => {
    const a = await engine();
    stubFetchOk();
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(a, readyState(VAULT)),
    });

    await settle(result);
    if (result.current.status !== "ready") throw new Error("unreachable");

    const b = await createEngine({
      store: memoryStore(),
      schema: schemaOncoLight,
      actor: "bruna" as never,
      replica: "aparelho-2" as never,
    });
    await b.record.commit(registerActor("actor-1", "Ana"));
    await a.record.commit(registerActor("actor-1", "Ana"));

    await act(async () => {
      await a.replication.import(b.replication.export({}));
    });

    expect(result.current.divergences).toHaveLength(1);
    expect(result.current.divergences.some(isActionableDivergence)).toBe(false);
  });

  it("does not re-scan divergences on a render the log had no part in", async () => {
    const e = await engine();
    stubFetchOk();
    const spy = vi.spyOn(e.replication, "divergences");
    const { result, rerender } = renderHook(() => useSyncState(), {
      wrapper: withProviders(e, readyState(VAULT)),
    });

    await settle(result);
    const callsAfterSettle = spy.mock.calls.length;
    expect(callsAfterSettle).toBeGreaterThan(0);

    rerender();
    rerender();

    expect(spy.mock.calls.length).toBe(callsAfterSettle);
  });

  it("syncs again when the window regains focus", async () => {
    const fetchMock = stubFetchOk();
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(await engine(), readyState(VAULT)),
    });

    await settle(result);
    fetchMock.mockClear();

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
    });
    await settle(result);

    expect(fetchMock).toHaveBeenCalled();
  });

  // focus is unreliable on an installed PWA resumed from background; visibilitychange is not.
  it("syncs again when the page becomes visible (PWA resume)", async () => {
    const fetchMock = stubFetchOk();
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(await engine(), readyState(VAULT)),
    });

    await settle(result);
    fetchMock.mockClear();

    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });
    await settle(result);

    expect(fetchMock).toHaveBeenCalled();
  });

  it("does not sync on visibilitychange while the page is hidden", async () => {
    const fetchMock = stubFetchOk();
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(await engine(), readyState(VAULT)),
    });

    await settle(result);
    fetchMock.mockClear();

    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("collapses focus and visibilitychange into one sync when both fire for the same resume", async () => {
    const fetchMock = stubFetchOk();
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(await engine(), readyState(VAULT)),
    });

    await settle(result);
    fetchMock.mockClear();

    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });
    await settle(result);

    expect(logPulls(fetchMock)).toBe(1);
  });

  it("resets lastError and gaps when the composed exchange changes", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetchMock);
    const e = await engine();
    let currentVault = readyState(VAULT);

    const { result, rerender } = renderHook(() => useSyncState(), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <EngineTestProvider engine={e}>
          <SyncProvider vault={currentVault} onRevoked={onRevoked}>
            {children}
          </SyncProvider>
        </EngineTestProvider>
      ),
    });

    await settle(result);
    if (result.current.status !== "ready") throw new Error("unreachable");
    expect(result.current.lastError).toBe(
      "Sem conexão agora. O que você registrou está guardado aqui e vai na próxima tentativa.",
    );

    currentVault = { ...VAULT, mediadorToken: "tok-456" };
    act(() => {
      rerender();
    });

    if (result.current.status !== "ready") throw new Error("unreachable");
    expect(result.current.lastError).toBeNull();
    expect(result.current.gaps).toBeNull();
  });

  it("syncs again when the browser reports connectivity restored", async () => {
    const fetchMock = stubFetchOk();
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(await engine(), readyState(VAULT)),
    });

    await settle(result);
    fetchMock.mockClear();

    await act(async () => {
      window.dispatchEvent(new Event("online"));
      await Promise.resolve();
    });
    await settle(result);

    expect(fetchMock).toHaveBeenCalled();
  });

  it("syncs on a standing timer while mounted, not just once", async () => {
    vi.useFakeTimers();
    const e = await engine();
    const fetchMock = stubFetchOk();
    renderHook(() => useSyncState(), { wrapper: withProviders(e, readyState(VAULT)) });

    const intervalMs = 5 * 60 * 1000;
    async function pollUntilCalled(budgetMs: number): Promise<number> {
      let spent = 0;
      while (fetchMock.mock.calls.length === 0 && spent < budgetMs) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(10);
        });
        spent += 10;
      }
      return spent;
    }

    const mountCycleCost = await pollUntilCalled(intervalMs);
    expect(fetchMock).toHaveBeenCalled();
    fetchMock.mockClear();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(intervalMs - mountCycleCost - 1);
    });
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await pollUntilCalled(1000);
    expect(fetchMock).toHaveBeenCalled();
  });

  it("does not let two concurrent triggers publish the same pending operation twice", async () => {
    const e = await engine();
    const fetchMock = stubFetchOk();
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(e, readyState(VAULT)),
    });

    await settle(result);
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    fetchMock.mockClear();
    if (result.current.status !== "ready") throw new Error("unreachable");
    const { syncNow } = result.current;

    await act(async () => {
      await Promise.all([syncNow(), syncNow()]);
    });

    const publishCalls = fetchMock.mock.calls.filter(
      ([, init]) => (init as RequestInit | undefined)?.method === "POST",
    );
    expect(publishCalls).toHaveLength(1);
    const [, publishInit] = publishCalls[0] as [string, RequestInit];
    const sent = JSON.parse(publishInit.body as string) as { opId: string }[];
    // 2: the clinical write and the content key minted alongside it.
    expect(sent).toHaveLength(2);

    await waitFor(() => {
      const pullCalls = fetchMock.mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method !== "POST",
      );
      expect(pullCalls.length).toBeGreaterThanOrEqual(2);
    });
  });

  it("reruns once after a trigger arrives mid-sync, instead of dropping it", async () => {
    let resolveFirstGet: ((value: Response) => void) | undefined;
    let getCalls = 0;
    const fetchMock = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return Promise.resolve(new Response("ok", { status: 200 }));
      getCalls += 1;
      if (getCalls === 1) {
        return new Promise<Response>((resolve) => {
          resolveFirstGet = resolve;
        });
      }
      return Promise.resolve(new Response("[]", { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    renderHook(() => useSyncState(), { wrapper: withProviders(await engine(), readyState(VAULT)) });

    while (fetchMock.mock.calls.length === 0) {
      await act(async () => {
        await Promise.resolve();
      });
    }

    window.dispatchEvent(new Event("online"));
    await act(async () => {
      await Promise.resolve();
    });
    fetchMock.mockClear();

    resolveFirstGet?.(new Response("[]", { status: 200 }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  });

  it("stops listening once unmounted", async () => {
    const fetchMock = stubFetchOk();
    const { result, unmount } = renderHook(() => useSyncState(), {
      wrapper: withProviders(await engine(), readyState(VAULT)),
    });

    await settle(result);
    fetchMock.mockClear();
    unmount();

    window.dispatchEvent(new Event("online"));
    await Promise.resolve();

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("removes the focus and visibilitychange listeners, and clears the standing timer, on unmount", async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetchOk();
    const { unmount } = renderHook(() => useSyncState(), {
      wrapper: withProviders(await engine(), readyState(VAULT)),
    });

    for (let round = 0; round < 20 && fetchMock.mock.calls.length === 0; round++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
    }
    expect(fetchMock).toHaveBeenCalled();

    unmount();
    fetchMock.mockClear();

    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("online"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1);
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("sync-context erasure", () => {
  /** Answers every route OK and records the bodies sent to /erasures. */
  function stubWithErasure(ok = true, status = 500) {
    const erasureBodies: unknown[] = [];
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (String(url).includes("/erasures") && init?.method === "POST") {
        erasureBodies.push(JSON.parse(init.body as string));
        return Promise.resolve(
          ok
            ? new Response(JSON.stringify({ erased: erasureBodies.length }), { status: 200 })
            : new Response(JSON.stringify({ error: "nope" }), { status }),
        );
      }
      return Promise.resolve(new Response("[]", { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    return { erasureBodies };
  }

  it("asks the mediador first, then drops the operations here", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Teste" }));
    const scopeIds = e.replication
      .export({})
      .filter((op) => op.scope === "p1")
      .map((op) => op.id);
    const { erasureBodies } = stubWithErasure();
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(e, readyState(VAULT)),
    });
    await settle(result);
    const ready = result.current;
    if (ready.status !== "ready") throw new Error("unreachable");

    const outcome = await act(async () => ready.erase(scopeIds));

    expect(outcome).toEqual({ ok: true });
    expect(erasureBodies).toEqual([{ opIds: scopeIds, blobNames: [] }]);
    expect(e.replication.export({}).filter((op) => op.scope === "p1")).toEqual([]);
  });

  it("keeps the operations when the mediador refuses, rather than dropping them locally", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Teste" }));
    const scopeIds = e.replication
      .export({})
      .filter((op) => op.scope === "p1")
      .map((op) => op.id);
    stubWithErasure(false);
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(e, readyState(VAULT)),
    });
    await settle(result);
    const ready = result.current;
    if (ready.status !== "ready") throw new Error("unreachable");

    const outcome = await act(async () => ready.erase(scopeIds));

    expect(outcome).toEqual({
      ok: false,
      error: "Algo deu errado no envio. Nada se perdeu, e a próxima tentativa envia tudo de novo.",
    });
    // Nothing dropped here: the mediador would still be serving them.
    expect(e.replication.export({}).filter((op) => op.scope === "p1")).toHaveLength(
      scopeIds.length,
    );
  });

  it("reports a withdrawal the erasure ran into, without waiting for the next sync", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Teste" }));
    const scopeIds = e.replication
      .export({})
      .filter((op) => op.scope === "p1")
      .map((op) => op.id);
    stubWithErasure(false, 403);
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(e, readyState(VAULT)),
    });
    await settle(result);
    const ready = result.current;
    if (ready.status !== "ready") throw new Error("unreachable");

    const outcome = await act(async () => ready.erase(scopeIds));

    expect(outcome.ok).toBe(false);
    expect(onRevoked).toHaveBeenCalled();
  });

  it("takes the patient's photographs with the erasure, here and at the mediador", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Teste" }));
    const contentHash = await putBlob(new Blob([new TextEncoder().encode("sealed photograph")]));
    await e.record.commit([
      event({ kind: "photo", id: "ph1" }, "p1", { session: "s1", contentHash }),
    ]);
    const scopeIds = e.replication
      .export({})
      .filter((op) => op.scope === "p1")
      .map((op) => op.id);
    const { erasureBodies } = stubWithErasure();
    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(e, readyState(VAULT)),
    });
    await settle(result);
    const ready = result.current;
    if (ready.status !== "ready") throw new Error("unreachable");

    const outcome = await act(async () => ready.erase(scopeIds));

    expect(outcome).toEqual({ ok: true });
    expect(erasureBodies[0]).toMatchObject({ blobNames: [contentHash] });
    // Nothing of the photograph is left on this device either.
    expect(await getBlob(contentHash)).toBeUndefined();
  });

  it("deletes what a tombstone the mediador already holds names, on an ordinary sync", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Teste" }));
    const scopeIds = e.replication
      .export({})
      .filter((op) => op.scope === "p1")
      .map((op) => op.id);
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (!String(url).includes("/erasures")) {
        return Promise.resolve(new Response("[]", { status: 200 }));
      }
      const since = Number(new URL(String(url), "http://x").searchParams.get("since") ?? "0");
      const rows = since === 0 ? scopeIds.map((opId, i) => ({ mark: i + 1, opId })) : [];
      return Promise.resolve(new Response(JSON.stringify(rows), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(e, readyState(VAULT)),
    });
    await settle(result);

    // Erased on another device; this one learns of it by draining the list.
    expect(e.replication.export({}).filter((op) => op.scope === "p1")).toEqual([]);
    // The version vector is untouched, so these are never asked for again.
    expect(e.replication.vv()["aparelho-1"]).toBe(scopeIds.length);
  });
});

describe("sync-context photographs", () => {
  beforeEach(async () => {
    await deleteCursorDatabase();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("runs the photograph pass in the same cycle, and reports what it found", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    await e.record.commit([
      event({ kind: "photo", id: "ph1" }, "p1", { session: "s1", contentHash: "a".repeat(64) }),
    ]);

    const fetchMock = vi
      .fn()
      .mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes("/blobs/missing")
            ? new Response(JSON.stringify({ missing: ["a".repeat(64)] }), { status: 200 })
            : new Response("[]", { status: 200 }),
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(e, readyState(VAULT)),
    });
    await settle(result);
    if (result.current.status !== "ready") throw new Error("unreachable");

    // Recorded here, held by the device that took it, not yet uploaded.
    expect(result.current.photos).toEqual({ sent: 0, received: 0, waiting: 1 });
  });

  it("leaves the record's own sync alone when the photographs fail", async () => {
    const e = await engine();
    await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    await e.record.commit([
      event({ kind: "photo", id: "ph1" }, "p1", { session: "s1", contentHash: "b".repeat(64) }),
    ]);

    const fetchMock = vi
      .fn()
      .mockImplementation((url: string) =>
        String(url).includes("/blobs")
          ? Promise.reject(new TypeError("photos are heavier than the connection"))
          : Promise.resolve(new Response("[]", { status: 200 })),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useSyncState(), {
      wrapper: withProviders(e, readyState(VAULT)),
    });
    await settle(result);
    if (result.current.status !== "ready") throw new Error("unreachable");

    // A megabyte that would not go is not a failed sync: what was written down
    // reached the mediador, and the screen must not say otherwise.
    expect(result.current.lastError).toBeNull();
    expect(result.current.photos).toBeNull();
  });
});
