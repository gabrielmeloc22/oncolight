import { createEngine, memoryStore } from "@multi-class-crdt/engine";
import { registerActor, schemaOncoLight } from "@multi-class-crdt/schema-oncolight";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasVault, type Vault } from "../../auth/vault.js";
import { thisReplicaId } from "../../identity.js";
import type { AdmissionPayload } from "../../keys/admission.js";
import { startQrScan } from "../../keys/qr-scan.js";
import { cryptoDeps } from "../../keys/workspace-keys.js";
import { deleteCursorDatabase } from "../../storage/cursors.js";
import { deleteDatabase, dexieStore } from "../../storage/dexie.js";
import { JoinDevice } from "./JoinDevice.js";

vi.mock("../../keys/qr-scan.js", () => ({ startQrScan: vi.fn() }));

const PASSWORD = "senha-do-aparelho-novo";
type LogRow = { readonly mark: number; readonly payload: string };

/** Simulates an insecure context: getRandomValues works, subtle doesn't. */
function stubCrypto(subtle: unknown): void {
  const real = globalThis.crypto;
  vi.stubGlobal("crypto", { getRandomValues: real.getRandomValues.bind(real), subtle });
}

/** Captures the `onDecode` callback `JoinDevice` wires up, so a test can simulate a camera read. */
function stubScanner(): {
  scan: (payload: AdmissionPayload) => boolean;
  scanRaw: (text: string) => boolean;
} {
  let captured: ((text: string) => boolean) | undefined;
  (startQrScan as unknown as ReturnType<typeof vi.fn>).mockImplementation(
    (_video: HTMLVideoElement, onDecode: (text: string) => boolean) => {
      captured = onDecode;
      return () => {};
    },
  );
  function scanRaw(text: string): boolean {
    if (!captured) throw new Error("test: the scanner was never started");
    return captured(text);
  }
  return { scan: (payload) => scanRaw(JSON.stringify(payload)), scanRaw };
}

const GRANT = "grant-de-teste-abc123";

/** The real admission payload shape: the key to the record and the grant that redeems it. */
function buildPayload(): {
  readonly payload: AdmissionPayload;
  readonly workspaceKeyBase64: string;
} {
  const rawKey = new Uint8Array(32);
  crypto.getRandomValues(rawKey);
  const workspaceKeyBase64 = btoa(String.fromCharCode(...rawKey));

  return {
    workspaceKeyBase64,
    payload: {
      workspaceKey: workspaceKeyBase64,
      grant: GRANT,
      actorId: "actor-origem-do-teste",
      actorName: "Helena Original",
      mediadorUrl: "https://mediador-de-teste.example",
      epoch: 0,
    },
  };
}

/** What the mediador's log already holds: the originating device's own actor registration, sealed for real. */
async function sealedActorRow(
  payload: AdmissionPayload,
  workspaceKeyBase64: string,
): Promise<LogRow> {
  const origin = await createEngine({
    store: memoryStore(),
    schema: schemaOncoLight,
    actor: payload.actorId as never,
    replica: "aparelho-origem" as never,
  });
  await origin.record.commit(registerActor(payload.actorId, payload.actorName));
  const [op] = origin.replication.export({});
  if (!op) throw new Error("fixture: registerActor produced no op");
  const deps = cryptoDeps(origin.replication, workspaceKeyBase64, payload.epoch);
  return { mark: 1, payload: await deps.seal(op) };
}

function stubMediador(
  opts: {
    readonly registerOk?: boolean;
    readonly networkFailure?: boolean;
    readonly serverLog?: readonly LogRow[];
  } = {},
): ReturnType<typeof vi.fn> {
  const { registerOk = true, networkFailure = false, serverLog = [] } = opts;
  let logCalls = 0;
  const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
    if (init?.method === "POST" && url.includes("/replicas")) {
      if (networkFailure) return Promise.reject(new Error("offline"));
      if (!registerOk) {
        return Promise.resolve(new Response(JSON.stringify({ error: "denied" }), { status: 403 }));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ token: "tok-nova-123" }), { status: 201 }),
      );
    }
    // A joining device drains the erasure list too; nothing has been erased here.
    if (url.includes("/erasures")) {
      return Promise.resolve(new Response("[]", { status: 200 }));
    }
    if (url.includes("/log")) {
      logCalls += 1;
      return Promise.resolve(
        new Response(JSON.stringify(logCalls === 1 ? serverLog : []), { status: 200 }),
      );
    }
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** Reading the code is the whole handover now, so the form appears straight after the scan. */
async function scanCode(
  scan: (payload: AdmissionPayload) => boolean,
  payload: AdmissionPayload,
): Promise<void> {
  scan(payload);
  await screen.findByLabelText("Senha");
}

async function fillPasswordAndSubmit(): Promise<void> {
  await userEvent.type(screen.getByLabelText("Senha"), PASSWORD);
  await userEvent.type(screen.getByLabelText("Confirmar senha"), PASSWORD);
  await userEvent.click(screen.getByRole("button", { name: "Entrar" }));
}

/** Ops this device itself authored, as opposed to ones it only pulled in from elsewhere. */
async function ownActorOps(): Promise<number> {
  const ops = await dexieStore().all();
  return ops.filter((op) => op.entity.kind === "actor" && op.replica === thisReplicaId()).length;
}

beforeEach(async () => {
  localStorage.clear();
  await deleteDatabase();
  await deleteCursorDatabase();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  localStorage.clear();
  await deleteDatabase();
  await deleteCursorDatabase();
});

describe("JoinDevice", () => {
  it("explains an insecure origin instead of offering a button that cannot work", async () => {
    const { payload } = buildPayload();
    const { scan } = stubScanner();
    stubCrypto(undefined);
    render(<JoinDevice onLogin={vi.fn()} onBack={vi.fn()} />);

    await scanCode(scan, payload);

    expect(screen.getByRole("alert").textContent).toMatch(/https ou localhost/i);
    const button = screen.getByRole("button", { name: "Entrar" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  }, 15_000);

  it("tells the person how to scan before anything has been read", () => {
    stubScanner();
    render(<JoinDevice onLogin={vi.fn()} onBack={vi.fn()} />);

    expect(
      screen.getByText(
        "Aponte a câmera para o código mostrado no aparelho que já está cadastrado.",
      ),
    ).toBeDefined();
  });

  it("keeps scanning, with a warning, after a code that is not an invitation", async () => {
    const { payload } = buildPayload();
    const { scan, scanRaw } = stubScanner();
    render(<JoinDevice onLogin={vi.fn()} onBack={vi.fn()} />);

    // An unrelated QR in the ward — an asset tag, a poster — not the admitting device's code.
    expect(scanRaw("https://fabricante.example/equipamento/numero-de-serie-12345")).toBe(false);

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Este código não é um código de admissão do OncoLight. Peça o código ao aparelho já cadastrado.",
    );
    // Still on the scanning step: the form never appeared.
    expect(screen.queryByLabelText("Senha")).toBeNull();

    // The decoder kept running, so the real admission code still gets through.
    expect(scan(payload)).toBe(true);
    await screen.findByLabelText("Senha");
  }, 15_000);

  it("redeems the grant from the code, at the mediador the code names", async () => {
    const { payload } = buildPayload();
    const { scan } = stubScanner();
    const fetchMock = stubMediador();
    const onLogin = vi.fn();
    render(<JoinDevice onLogin={onLogin} onBack={vi.fn()} />);

    await scanCode(scan, payload);
    await fillPasswordAndSubmit();

    // Waits for the whole submit flow to settle, not just the one fetch call —
    // an in-flight promise still writing after the test returns would leak into the next test.
    await vi.waitFor(() => expect(onLogin).toHaveBeenCalledOnce(), { timeout: 15_000 });
    const call = fetchMock.mock.calls.find((args: unknown[]) =>
      (args[0] as string).includes("/replicas"),
    );
    const [url, init] = call as [string, RequestInit];
    expect(url).toBe(`${payload.mediadorUrl}/replicas`);
    const body = JSON.parse(init.body as string) as { replicaId: string; grant: string };
    expect(body.grant).toBe(GRANT);
    expect(body.replicaId).toBe(thisReplicaId());
  }, 15_000);

  it("leaves no vault when the grant is already spent", async () => {
    const { payload } = buildPayload();
    const { scan } = stubScanner();
    stubMediador({ registerOk: false });
    const onLogin = vi.fn();
    render(<JoinDevice onLogin={onLogin} onBack={vi.fn()} />);

    await scanCode(scan, payload);
    await fillPasswordAndSubmit();

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Este código já foi usado ou expirou. Peça um novo código no aparelho que já está cadastrado.",
    );
    expect(hasVault()).toBe(false);
    expect(onLogin).not.toHaveBeenCalled();
  }, 15_000);

  it("blames the mediador, not the grant, for a plain network failure", async () => {
    const { payload } = buildPayload();
    const { scan } = stubScanner();
    stubMediador({ networkFailure: true });
    const onLogin = vi.fn();
    render(<JoinDevice onLogin={onLogin} onBack={vi.fn()} />);

    await scanCode(scan, payload);
    await fillPasswordAndSubmit();

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Não foi possível concluir a entrada. Tente novamente.",
    );
    expect(hasVault()).toBe(false);
    expect(onLogin).not.toHaveBeenCalled();
  }, 15_000);

  it("keeps the same author, and the key from the code, when joining as the same person", async () => {
    const { payload, workspaceKeyBase64 } = buildPayload();
    const serverLog = [await sealedActorRow(payload, workspaceKeyBase64)];
    const { scan } = stubScanner();
    stubMediador({ serverLog });
    const onLogin = vi.fn();
    render(<JoinDevice onLogin={onLogin} onBack={vi.fn()} />);

    await scanCode(scan, payload);
    // "Sou eu mesmo, em outro aparelho" is the default choice — nothing else to pick.
    await fillPasswordAndSubmit();

    await vi.waitFor(() => expect(onLogin).toHaveBeenCalledOnce(), { timeout: 15_000 });
    const vault = onLogin.mock.calls[0]?.[0] as Vault;
    expect(vault.actorId).toBe(payload.actorId);
    expect(vault.mediadorUrl).toBe(payload.mediadorUrl);
    // The code carries the key itself, so the joining device must store that one and no other.
    expect(vault.workspaceKey).toBe(workspaceKeyBase64);
    expect(await ownActorOps()).toBe(0);
  }, 20_000);

  it("requires a name before joining as someone else", async () => {
    const { payload } = buildPayload();
    const { scan } = stubScanner();
    const fetchMock = stubMediador();
    render(<JoinDevice onLogin={vi.fn()} onBack={vi.fn()} />);

    await scanCode(scan, payload);
    await userEvent.click(screen.getByLabelText("Sou outra pessoa"));
    // Whitespace satisfies the field's own `required`, so only the app's own trim check catches it.
    await userEvent.type(screen.getByLabelText("Seu nome"), "   ");
    await fillPasswordAndSubmit();

    expect((await screen.findByRole("alert")).textContent).toMatch(/informe seu nome/i);
    expect(fetchMock).not.toHaveBeenCalled();
  }, 15_000);

  it("refuses to proceed when the two password fields do not match", async () => {
    const { payload } = buildPayload();
    const { scan } = stubScanner();
    const fetchMock = stubMediador();
    render(<JoinDevice onLogin={vi.fn()} onBack={vi.fn()} />);

    await scanCode(scan, payload);
    await userEvent.type(screen.getByLabelText("Senha"), PASSWORD);
    await userEvent.type(screen.getByLabelText("Confirmar senha"), `${PASSWORD}-diferente`);
    await userEvent.click(screen.getByRole("button", { name: "Entrar" }));

    expect((await screen.findByRole("alert")).textContent).toMatch(/não coincidem/i);
    expect(fetchMock).not.toHaveBeenCalled();
  }, 15_000);

  it("records a new author when joining as someone else", async () => {
    const { payload } = buildPayload();
    const { scan } = stubScanner();
    stubMediador({ serverLog: [] });
    const onLogin = vi.fn();
    render(<JoinDevice onLogin={onLogin} onBack={vi.fn()} />);

    await scanCode(scan, payload);
    await userEvent.click(screen.getByLabelText("Sou outra pessoa"));
    await userEvent.type(screen.getByLabelText("Seu nome"), "Rita");
    await fillPasswordAndSubmit();

    await vi.waitFor(() => expect(onLogin).toHaveBeenCalledOnce(), { timeout: 15_000 });
    const vault = onLogin.mock.calls[0]?.[0] as Vault;
    expect(vault.actorId).not.toBe(payload.actorId);
    expect(vault.actorName).toBe("Rita");
    expect(await ownActorOps()).toBe(1);
  }, 20_000);
});
