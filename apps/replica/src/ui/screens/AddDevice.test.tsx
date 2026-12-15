import { render, screen } from "@testing-library/react";
import QRCode from "qrcode";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Vault } from "../../auth/vault.js";
import { AddDevice } from "./AddDevice.js";

function testVault(overrides: Partial<Vault> = {}): Vault {
  const key = new Uint8Array(32);
  crypto.getRandomValues(key);
  return {
    actorId: "actor-aparelho-de-origem-do-teste-de-tela",
    actorName: "Helena Admissao Aparelho De Origem",
    workspaceKey: btoa(String.fromCharCode(...key)),
    epoch: 0,
    mediadorToken: "tok-admissao-abc123",
    ...overrides,
  };
}

// Mirrors what the mediador actually answers, validity included.
function stubGrant(grant = "grant-de-teste-abc", validForMinutes = 10): ReturnType<typeof vi.fn> {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify({ grant, validForMinutes }), { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function mount(vault: Vault) {
  render(
    <MemoryRouter>
      <AddDevice vault={vault} />
    </MemoryRouter>,
  );
}

async function decodedQrSvg(): Promise<string> {
  const img = (await screen.findByAltText("Código QR de admissão")) as HTMLImageElement;
  return decodeURIComponent(img.src.replace(/^data:image\/svg\+xml,/, ""));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("AddDevice", () => {
  it("asks the mediador for an admission grant, authenticated by this device's own token", async () => {
    const fetchMock = stubGrant();
    mount(testVault({ mediadorToken: "tok-admissao-abc123" }));

    await screen.findByAltText("Código QR de admissão");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/admissions");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer tok-admissao-abc123",
    );
  });

  it("shows a QR code and how long it lasts, once the grant arrives", async () => {
    stubGrant();
    mount(testVault());

    const svg = await decodedQrSvg();
    expect(svg).toContain("<svg");

    expect(
      screen.getByText("Este código vale por 10 minutos e só pode ser usado uma vez."),
    ).toBeDefined();
  });

  it("states the validity the mediador reported, not a duration of its own", async () => {
    stubGrant("grant-de-teste-abc", 3);
    mount(testVault());

    expect(
      await screen.findByText("Este código vale por 3 minutos e só pode ser usado uma vez."),
    ).toBeDefined();
  });

  it("shows a loading message before the grant arrives", () => {
    stubGrant();
    mount(testVault());

    expect(screen.getByText("Preparando o código de admissão...")).toBeDefined();
  });

  it("requests the grant at the configured mediador, not just the page's own origin", async () => {
    vi.stubEnv("VITE_MEDIADOR_URL", "https://mediador-configurado.example");
    const fetchMock = stubGrant();
    mount(testVault());

    await screen.findByAltText("Código QR de admissão");

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://mediador-configurado.example/admissions");
  });

  it("explains failure instead of leaving the screen stuck loading", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    mount(testVault());

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/não foi possível gerar um código de acesso/i);
  });

  it("refuses to even try without this device's own mediador token", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    // Built without the property at all — exactOptionalPropertyTypes forbids `mediadorToken: undefined`.
    const { mediadorToken, ...withoutToken } = testVault();
    mount(withoutToken);

    expect(await screen.findByRole("alert")).toBeDefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says the code is shown in person, because reading it is joining the team", async () => {
    stubGrant();
    mount(testVault());

    await screen.findByAltText("Código QR de admissão");

    expect(screen.getByText(/pessoalmente/i)).toBeDefined();
    expect(screen.getByText(/quem ler o código entra na equipe/i)).toBeDefined();
    expect(screen.getByText(/não envie esta tela por mensagem/i)).toBeDefined();
  });

  it("encodes the key and the grant together: the code is the whole credential", async () => {
    // The rendered SVG is module coordinates, not text — spying on the encoder's actual input is
    // what shows what the code carries. Both halves travel in it, which is the cost of dropping
    // the spoken phrase and the reason the screen above says to hand it over face to face.
    const encodeSpy = vi.spyOn(QRCode, "toString");
    stubGrant("grant-que-vai-no-codigo");
    const vault = testVault();
    mount(vault);

    await decodedQrSvg();

    expect(encodeSpy).toHaveBeenCalledTimes(1);
    const encodedText = encodeSpy.mock.calls[0]?.[0] as string;
    expect(encodedText).toContain(vault.workspaceKey);
    expect(encodedText).toContain("grant-que-vai-no-codigo");
    encodeSpy.mockRestore();
  });
});
