import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Vault } from "../../auth/vault.js";
import { RecoverAccess } from "./RecoverAccess.js";

const openVault = vi.fn();
const registerReplica = vi.fn();
const saveVault = vi.fn();
const sealVault = vi.fn();
const readVault = vi.fn();
const deleteDatabase = vi.fn().mockResolvedValue(undefined);
const deleteCursorDatabase = vi.fn().mockResolvedValue(undefined);
const clearDrafts = vi.fn().mockResolvedValue(undefined);
const reload = vi.fn();

vi.mock("../../auth/vault.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../auth/vault.js")>()),
  openVault: (...a: unknown[]) => openVault(...a),
  registerReplica: (...a: unknown[]) => registerReplica(...a),
  saveVault: (...a: unknown[]) => saveVault(...a),
  sealVault: (...a: unknown[]) => sealVault(...a),
  readVault: () => readVault(),
}));
vi.mock("../../storage/dexie.js", () => ({ deleteDatabase: () => deleteDatabase() }));
vi.mock("../../storage/cursors.js", () => ({ deleteCursorDatabase: () => deleteCursorDatabase() }));
vi.mock("../../drafts/store.js", () => ({ clearDrafts: () => clearDrafts() }));

const vault: Vault = { actorId: "a1", actorName: "Ana", workspaceKey: "k", epoch: 0 };

function renderRecover(props: Parameters<typeof RecoverAccess>[0] = {}) {
  render(
    <MemoryRouter>
      <RecoverAccess {...props} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  Object.defineProperty(window, "location", {
    value: { ...window.location, reload },
    writable: true,
  });
});

describe("RecoverAccess, signed out", () => {
  it("says the password cannot be reset rather than pretending to send a link", () => {
    renderRecover();

    expect(screen.getByText(/A senha não pode ser recuperada/)).toBeDefined();
    expect(screen.queryByText(/e-mail|email|link/i)).toBeNull();
  });

  it("will not start over until the confirmation word is typed exactly", async () => {
    renderRecover();
    await userEvent.click(screen.getByRole("button", { name: "Começar de novo neste aparelho" }));

    const erase = screen.getByRole("button", { name: "Confirmar e começar de novo" });
    expect(erase).toHaveProperty("disabled", true);

    await userEvent.type(screen.getByLabelText(/digite RECOMEÇAR/), "recomeçar");
    expect(screen.getByRole("button", { name: "Confirmar e começar de novo" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(deleteDatabase).not.toHaveBeenCalled();

    await userEvent.clear(screen.getByLabelText(/digite RECOMEÇAR/));
    await userEvent.type(screen.getByLabelText(/digite RECOMEÇAR/), "RECOMEÇAR");
    expect(screen.getByRole("button", { name: "Confirmar e começar de novo" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("clears the vault and the local databases once confirmed", async () => {
    localStorage.setItem("oncolight.cofre", "{}");
    renderRecover();

    await userEvent.click(screen.getByRole("button", { name: "Começar de novo neste aparelho" }));
    await userEvent.type(screen.getByLabelText(/digite RECOMEÇAR/), "RECOMEÇAR");
    await userEvent.click(screen.getByRole("button", { name: "Confirmar e começar de novo" }));

    expect(localStorage.getItem("oncolight.cofre")).toBeNull();
    expect(deleteDatabase).toHaveBeenCalled();
    expect(deleteCursorDatabase).toHaveBeenCalled();
    expect(clearDrafts).toHaveBeenCalled();
  });
});

describe("RecoverAccess, signed in", () => {
  it("refuses a wrong password without touching the stored vault", async () => {
    readVault.mockReturnValue({ v: 2 });
    openVault.mockResolvedValue(undefined);
    const onVaultChange = vi.fn();
    renderRecover({ vault, onVaultChange });

    await userEvent.click(screen.getByRole("button", { name: "Registrar este aparelho" }));
    await userEvent.type(screen.getByLabelText("Confirme sua senha"), "errada");
    await userEvent.click(screen.getByRole("button", { name: "Confirmar registro" }));

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Senha incorreta.");
    expect(registerReplica).not.toHaveBeenCalled();
    expect(saveVault).not.toHaveBeenCalled();
    expect(onVaultChange).not.toHaveBeenCalled();
  });

  it("explains a closed workspace instead of failing silently", async () => {
    readVault.mockReturnValue({ v: 2 });
    openVault.mockResolvedValue(vault);
    registerReplica.mockResolvedValue({ ok: false, reason: "closed" });
    renderRecover({ vault, onVaultChange: vi.fn() });

    await userEvent.click(screen.getByRole("button", { name: "Registrar este aparelho" }));
    await userEvent.type(screen.getByLabelText("Confirme sua senha"), "certa");
    await userEvent.click(screen.getByRole("button", { name: "Confirmar registro" }));

    expect((await screen.findByRole("alert")).textContent).toMatch(
      /liberar o acesso daqui por código/,
    );
    expect(saveVault).not.toHaveBeenCalled();
  });

  it("keeps the new token on success, so the device stops being unregistered", async () => {
    readVault.mockReturnValue({ v: 2 });
    openVault.mockResolvedValue(vault);
    registerReplica.mockResolvedValue({ ok: true, token: "t-123" });
    sealVault.mockResolvedValue({ v: 2, sealed: true });
    const onVaultChange = vi.fn();
    renderRecover({ vault, onVaultChange });

    await userEvent.click(screen.getByRole("button", { name: "Registrar este aparelho" }));
    await userEvent.type(screen.getByLabelText("Confirme sua senha"), "certa");
    await userEvent.click(screen.getByRole("button", { name: "Confirmar registro" }));

    expect(onVaultChange).toHaveBeenCalledWith({ ...vault, mediadorToken: "t-123" });
    expect(saveVault).toHaveBeenCalledWith({ v: 2, sealed: true });
  });
});
