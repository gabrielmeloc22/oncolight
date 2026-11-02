import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { saveVault, sealVault } from "../auth/vault.js";
// Exception to the storage/ boundary — needs the real deleteDatabase to reset the database this render creates.
import { deleteDatabase } from "../storage/dexie.js";
import { App } from "./App.js";

// Low iterations only in tests; production uses 600 thousand.
const FAST_ITERATIONS = 1_000;
const PASSWORD = "senha-com-doze-caracteres";

describe("App routing", () => {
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
    localStorage.clear();
    await deleteDatabase();
    window.history.pushState({}, "", "/");
  });

  async function loginAndWaitForApp() {
    render(<App />);
    await userEvent.type(screen.getByLabelText("Senha"), PASSWORD);
    await userEvent.click(screen.getByRole("button", { name: "Entrar" }));
  }

  // Sign-in renders before the engine exists, so it used to render outside the
  // router too. Password recovery is reachable from there and its header
  // navigates, which left a blank screen.
  it("opens password recovery from sign-in, before anyone has logged in", async () => {
    render(<App />);

    await userEvent.click(screen.getByRole("button", { name: "Esqueceu a senha?" }));

    expect(await screen.findByRole("heading", { name: "Esqueci minha senha" })).toBeDefined();
    expect(screen.getByText(/A senha não pode ser recuperada/)).toBeDefined();
  });

  // Every unmatched path redirects to Home, so a route that silently stops
  // resolving looks exactly like a working app. Each one is named here instead.
  const ROUTES: readonly (readonly [string, string])[] = [
    ["/education", "Educação em Saúde"],
    ["/attachments", "Anexos"],
    ["/about", "Sobre o App"],
    // This vault never registered, so SyncStatus renders not-registered without faking a mediador.
    ["/sync", "Sincronização"],
    // No mediadorToken either, so AddDevice's grant request fails fast — the heading
    // still proves the route reached it rather than the catch-all.
    ["/devices/add", "Adicionar aparelho"],
  ];

  for (const [path, heading] of ROUTES) {
    it(`routes ${path} to its own screen, not the catch-all`, async () => {
      window.history.pushState({}, "", path);
      await loginAndWaitForApp();

      expect(await screen.findByRole("heading", { name: heading })).toBeDefined();
      expect(screen.queryByText(/^Olá,/)).toBeNull();
    });
  }

  // An installed PWA has no back button, so every screen needs an explicit way back to Home.
  describe("returning to Home", () => {
    it("reaches Home from the patient tab, from anywhere in the app", async () => {
      window.history.pushState({}, "", "/education");
      await loginAndWaitForApp();
      expect(await screen.findByRole("heading", { name: "Educação em Saúde" })).toBeDefined();

      await userEvent.click(screen.getByRole("link", { name: "Paciente" }));

      expect(await screen.findByText(/^Olá,/)).toBeDefined();
    });

    it("keeps the patient tab marked current while inside the patient area", async () => {
      window.history.pushState({}, "", "/patients");
      await loginAndWaitForApp();

      const tab = await screen.findByRole("link", { name: "Paciente" });
      expect(tab.getAttribute("aria-current")).toBe("page");
      expect(screen.getByRole("link", { name: "Sobre" }).getAttribute("aria-current")).toBeNull();
    });
  });
});
