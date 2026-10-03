import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Vault } from "../../auth/vault.js";
import { hasVault } from "../../auth/vault.js";
import { Login } from "./Login.js";

const PASSWORD = "senha-longa-o-bastante";

async function enrol(password: string, confirmation: string): Promise<void> {
  await userEvent.type(screen.getByLabelText("Seu nome"), "Ana");
  await userEvent.type(screen.getByLabelText("Senha"), password);
  await userEvent.type(screen.getByLabelText("Confirmar senha"), confirmation);
  await userEvent.click(screen.getByRole("button", { name: "Criar acesso" }));
}

/** The mediador's real answer to a successful `POST /replicas`. */
function stubSuccessfulRegistration(token = "tok-123"): ReturnType<typeof vi.fn> {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify({ token }), { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** Simulates an insecure context: getRandomValues works, subtle doesn't. */
function stubCrypto(subtle: unknown): void {
  const real = globalThis.crypto;
  vi.stubGlobal("crypto", { getRandomValues: real.getRandomValues.bind(real), subtle });
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("Login", () => {
  it("explains an insecure origin instead of offering a button that cannot work", () => {
    stubCrypto(undefined);
    render(<Login onLogin={vi.fn()} />);

    expect(screen.getByRole("alert").textContent).toMatch(/https ou localhost/i);
    const button = screen.getByRole("button", { name: "Criar acesso" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("surfaces a failed enrolment instead of leaving the button looking unpressed", async () => {
    stubSuccessfulRegistration();
    stubCrypto({ importKey: () => Promise.reject(new Error("no")) });
    const onLogin = vi.fn();
    render(<Login onLogin={onLogin} />);

    await enrol(PASSWORD, PASSWORD);

    expect(await screen.findByRole("alert")).toBeDefined();
    expect(onLogin).not.toHaveBeenCalled();
  });

  it("enrols normally when the context is secure", async () => {
    stubSuccessfulRegistration();
    const onLogin = vi.fn();
    render(<Login onLogin={onLogin} />);

    await enrol(PASSWORD, PASSWORD);

    // PBKDF2 at the production iteration count takes real time, hence the longer timeout.
    await vi.waitFor(() => expect(onLogin).toHaveBeenCalledOnce(), { timeout: 10_000 });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("refuses to enrol when the confirmation does not match", async () => {
    const onLogin = vi.fn();
    render(<Login onLogin={onLogin} />);

    await enrol(PASSWORD, `${PASSWORD}-diferente`);

    expect((await screen.findByRole("alert")).textContent).toMatch(/não coincidem/i);
    expect(onLogin).not.toHaveBeenCalled();
  });

  it("reveals both password fields together so the typed value can be checked", async () => {
    render(<Login onLogin={vi.fn()} />);
    const senha = screen.getByLabelText("Senha") as HTMLInputElement;
    const confirmar = screen.getByLabelText("Confirmar senha") as HTMLInputElement;

    expect(senha.type).toBe("password");
    expect(confirmar.type).toBe("password");

    await userEvent.click(screen.getByRole("button", { name: "Mostrar a senha" }));

    expect(senha.type).toBe("text");
    expect(confirmar.type).toBe("text");
  });

  it("says the first access creates the workspace and administers it", () => {
    render(<Login onLogin={vi.fn()} />);

    expect(screen.getByText("Primeiro acesso")).toBeDefined();
    expect(screen.getByText(/administra/i)).toBeDefined();
    expect(screen.getByText(/não pode ser redefinida/i)).toBeDefined();
  });

  it("offers to enter with a code on first access, and can return from it", async () => {
    render(<Login onLogin={vi.fn()} />);

    await userEvent.click(screen.getByRole("button", { name: "Entrar com código" }));
    expect(await screen.findByRole("heading", { name: "Entrar com código" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Criar acesso" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Voltar" }));
    expect(screen.getByRole("button", { name: "Criar acesso" })).toBeDefined();
  });

  it("does not offer to enter with a code once the device is already enrolled", async () => {
    stubSuccessfulRegistration();
    render(<Login onLogin={vi.fn()} />);
    await enrol(PASSWORD, PASSWORD);
    await vi.waitFor(() => expect(screen.queryByText("Primeiro acesso")).toBeNull(), {
      timeout: 10_000,
    });

    cleanup();
    render(<Login onLogin={vi.fn()} />);

    expect(screen.queryByRole("button", { name: "Entrar com código" })).toBeNull();
  });

  it("asks for no confirmation once the device is already enrolled", async () => {
    stubSuccessfulRegistration();
    render(<Login onLogin={vi.fn()} />);
    await enrol(PASSWORD, PASSWORD);
    await vi.waitFor(() => expect(screen.queryByText("Primeiro acesso")).toBeNull(), {
      timeout: 10_000,
    });

    cleanup();
    render(<Login onLogin={vi.fn()} />);

    expect(screen.queryByLabelText("Confirmar senha")).toBeNull();
    expect(screen.queryByText("Primeiro acesso")).toBeNull();
    expect(screen.getByRole("button", { name: "Entrar" })).toBeDefined();
  });

  it("registers the replica and seals the token into the vault", async () => {
    const fetchMock = stubSuccessfulRegistration("tok-abc");
    const onLogin = vi.fn();
    render(<Login onLogin={onLogin} />);

    await enrol(PASSWORD, PASSWORD);

    await vi.waitFor(() => expect(onLogin).toHaveBeenCalledOnce(), { timeout: 10_000 });
    const vault = onLogin.mock.calls[0]?.[0] as Vault;
    expect(vault.mediadorToken).toBe("tok-abc");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/replicas");
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body as string) as { replicaId: string };
    expect(typeof body.replicaId).toBe("string");
    expect(body.replicaId.length).toBeGreaterThan(0);
  });

  it("persists nothing when registration fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const onLogin = vi.fn();
    render(<Login onLogin={onLogin} />);

    await enrol(PASSWORD, PASSWORD);

    const alertText = (await screen.findByRole("alert")).textContent;
    // Matches on the accented letters specifically, to catch a diacritics slip.
    expect(alertText).toMatch(/não foi possível concluir/i);
    expect(onLogin).not.toHaveBeenCalled();
    expect(hasVault()).toBe(false);
  });

  it("leaves the replica id in place after a failed bootstrap, though no vault is created", async () => {
    // Same key identity.ts uses internally, to observe a side effect of thisReplicaId().
    const REPLICA_ID_KEY = "oncolight.replica.id";
    expect(localStorage.getItem(REPLICA_ID_KEY)).toBeNull();

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    render(<Login onLogin={vi.fn()} />);

    await enrol(PASSWORD, PASSWORD);

    expect(await screen.findByRole("alert")).toBeDefined();
    expect(hasVault()).toBe(false);
    // Atomicity means no vault without an announced replica, not nothing written — the replica id is non-secret and reused on retry.
    expect(localStorage.getItem(REPLICA_ID_KEY)).not.toBeNull();
  });

  it("explains a closed workspace instead of failing silently", async () => {
    // 409 means a replica is already registered.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 409 })));
    const onLogin = vi.fn();
    render(<Login onLogin={onLogin} />);

    await enrol(PASSWORD, PASSWORD);

    const alertText = (await screen.findByRole("alert")).textContent;
    expect(alertText).toMatch(/precisa ser admitido a partir de outro aparelho já autorizado/i);
    expect(alertText).toMatch(/peça a quem administra o oncolight na sua equipe/i);
    expect(onLogin).not.toHaveBeenCalled();
    expect(hasVault()).toBe(false);
  });
});
