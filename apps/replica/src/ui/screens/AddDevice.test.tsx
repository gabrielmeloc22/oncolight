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

function stubGrant(grant = "grant-de-teste-abc"): ReturnType<typeof vi.fn> {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify({ grant }), { status: 201 }));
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

  it("shows a six-word phrase and a QR code once the grant arrives", async () => {
    stubGrant();
    mount(testVault());

    const phraseSection = await screen.findByRole("heading", { name: "Frase de admissão" });
    const phraseText = phraseSection.nextElementSibling?.textContent ?? "";
    expect(phraseText.trim().split(" ")).toHaveLength(6);

    const svg = await decodedQrSvg();
    expect(svg).toContain("<svg");
  });

  it("explains failure instead of leaving the screen stuck loading", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    mount(testVault());

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/não foi possível obter um código de admissão/i);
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

  it("tells the person the phrase travels by voice, never by screen", async () => {
    stubGrant();
    mount(testVault());

    await screen.findByAltText("Código QR de admissão");

    expect(screen.getByText(/diga esta frase em voz alta/i)).toBeDefined();
    expect(screen.getByText(/nunca deve ser digitada a partir desta tela/i)).toBeDefined();
  });

  it("never leaks the workspace key into the rendered code", async () => {
    // A QR's rendered SVG is module coordinates, not text — checking that string for the
    // key would pass even if the key were encoded in the clear. Spying on what is actually
    // handed to the encoder is the assertion that distinguishes "encoded" from "encrypted".
    const encodeSpy = vi.spyOn(QRCode, "toString");
    stubGrant();
    const vault = testVault();
    mount(vault);

    await decodedQrSvg();

    expect(encodeSpy).toHaveBeenCalledTimes(1);
    const encodedText = encodeSpy.mock.calls[0]?.[0] as string;
    expect(encodedText).not.toContain(vault.workspaceKey);
    encodeSpy.mockRestore();
  });
});
