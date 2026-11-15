import { createEngine, memoryStore, type Op } from "@multi-class-crdt/engine";
import {
  patientList,
  schemaOncoLight,
  sessionDetail,
  sessionList,
} from "@multi-class-crdt/schema-oncolight";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openVault, readVault } from "./auth/vault.js";
import { cryptoDeps } from "./keys/workspace-keys.js";
import { deleteCursorDatabase } from "./storage/cursors.js";
import { deleteDatabase } from "./storage/dexie.js";
import { App } from "./ui/App.js";

const PASSWORD = "senha-com-doze-caracteres";
const SESSION_DATE = "2026-10-29";

type Row = { readonly mark: number; readonly payload: string };

/**
 * Stands in for the mediador over HTTP: it keeps the sealed rows it is given and
 * serves them back by mark, which is all a replica ever asks of it. The rows are
 * never opened here, so nothing in this fake can supply a key the app did not send.
 */
function fakeMediador() {
  const rows: Row[] = [];
  let withdrawn = false;

  const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
    const path = new URL(String(url), "http://x");

    // What the mediador answers a device whose access the team withdrew. It is
    // 403 rather than 401 precisely so a replica can tell the two apart.
    if (withdrawn && path.pathname !== "/replicas") {
      return Promise.resolve(new Response(JSON.stringify({ error: "revoked" }), { status: 403 }));
    }

    if (init?.method === "POST" && path.pathname === "/replicas") {
      return Promise.resolve(new Response(JSON.stringify({ token: "tok-1" }), { status: 201 }));
    }
    if (init?.method === "POST" && path.pathname === "/log") {
      const sent = JSON.parse(init.body as string) as { readonly payload: string }[];
      for (const { payload } of sent) rows.push({ mark: rows.length + 1, payload });
      return Promise.resolve(
        new Response(JSON.stringify({ accepted: sent.length }), { status: 200 }),
      );
    }
    if (path.pathname === "/log") {
      const since = Number(path.searchParams.get("since") ?? "0");
      return Promise.resolve(
        new Response(JSON.stringify(rows.filter((r) => r.mark > since)), { status: 200 }),
      );
    }
    if (path.pathname === "/erasures") {
      return Promise.resolve(new Response("[]", { status: 200 }));
    }
    return Promise.reject(new Error(`unexpected request: ${url}`));
  });

  vi.stubGlobal("fetch", fetchMock);
  return {
    rows,
    withdraw() {
      withdrawn = true;
    },
  };
}

/** The workspace key the app sealed into its own vault — what admission hands a second device. */
async function workspaceKeyFromVault(): Promise<string> {
  const sealed = readVault();
  if (!sealed) throw new Error("the app stored no vault");
  const vault = await openVault(PASSWORD, sealed);
  if (!vault) throw new Error("the stored vault did not open with this password");
  return vault.workspaceKey;
}

/** A second device: it holds the workspace key and nothing else, and reads only what the mediador served. */
async function secondDevice(rows: readonly Row[], workspaceKey: string) {
  const b = await createEngine({
    store: memoryStore(),
    schema: schemaOncoLight,
    actor: "bruna" as never,
    replica: "aparelho-2" as never,
  });
  const { open } = cryptoDeps(b.replication, workspaceKey, 0);

  const opened: Op[] = [];
  for (const row of rows) {
    const result = await open(row.payload);
    if ("unreadable" in result)
      throw new Error(`a row this device holds the key for was unreadable`);
    opened.push(result);
  }
  await b.replication.import(opened);
  return b;
}

beforeEach(async () => {
  localStorage.clear();
  await deleteDatabase();
  await deleteCursorDatabase();
  window.history.pushState({}, "", "/");
});

afterEach(async () => {
  vi.unstubAllGlobals();
  localStorage.clear();
  await deleteDatabase();
  await deleteCursorDatabase();
  window.history.pushState({}, "", "/");
});

/**
 * The whole app, once, the way the first person to open it uses it: enrol, register
 * a child, record a session, read it back, and have a second device arrive at the
 * same record through the mediador alone. Every screen test below this one checks
 * one screen in isolation; this is the only one that proves they compose.
 */
describe("a first session, end to end", () => {
  it("enrols, records a session, and converges with a second device", async () => {
    const { rows } = fakeMediador();

    render(<App />);

    // Enrolment. PBKDF2 runs at the production iteration count here, hence the waits.
    await userEvent.type(screen.getByLabelText("Seu nome"), "Ana Carolina");
    await userEvent.type(screen.getByLabelText("Senha"), PASSWORD);
    await userEvent.type(screen.getByLabelText("Confirmar senha"), PASSWORD);
    await userEvent.click(screen.getByRole("button", { name: "Criar acesso" }));

    expect(await screen.findByText("Ana Carolina", {}, { timeout: 20_000 })).toBeDefined();

    // Registering a child.
    await userEvent.click(screen.getByRole("link", { name: "Ver todos" }));
    // The header's icon and the dashed card below it carry the same name; either does.
    const [newPatient] = await screen.findAllByRole("link", { name: "Novo paciente" });
    if (!newPatient) throw new Error("the patient list offered no way to add one");
    await userEvent.click(newPatient);
    await userEvent.type(await screen.findByLabelText("Nome do paciente"), "Beatriz Teste");
    await userEvent.type(screen.getByLabelText("Diagnóstico"), "LLA");
    await userEvent.type(screen.getByLabelText("Prontuário"), "0001");
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));

    // The profile opens on the child just registered, with no session yet.
    expect(await screen.findByRole("heading", { name: "Beatriz Teste" })).toBeDefined();
    expect(screen.getByText("Nenhuma sessão registrada.")).toBeDefined();

    // Recording a session.
    await userEvent.click(screen.getByRole("link", { name: "Nova sessão" }));
    // A date input takes the whole value at once, and this one is deliberately
    // not today's, so the assertions below read the field rather than a default.
    const date = await screen.findByLabelText("Data");
    await userEvent.clear(date);
    fireEvent.change(date, { target: { value: SESSION_DATE } });
    await userEvent.type(screen.getByLabelText("Extensionista"), "Ana Carolina");
    await userEvent.click(screen.getByRole("button", { name: "Descrição das lesões" }));
    await userEvent.selectOptions(await screen.findByLabelText("Grau de mucosite oral (0–4)"), "2");
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));

    // Back on the profile, read as the nurse would read it.
    expect(await screen.findByRole("heading", { name: "Beatriz Teste" })).toBeDefined();
    expect(await screen.findByText(SESSION_DATE)).toBeDefined();
    expect(screen.getByText(/Mucosite grau 2/)).toBeDefined();

    // Publishing, from the screen that reports it: the nurse opens Sincronização
    // and syncs. Waiting on rows.length alone would pass on the enrolment rows
    // that went up before this child existed.
    await userEvent.click(screen.getByRole("link", { name: "Paciente" }));
    await userEvent.click(await screen.findByRole("link", { name: /^Sincronização/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Sincronizar agora" }));

    expect(
      await screen.findByText("Nada aguardando envio.", {}, { timeout: 20_000 }),
    ).toBeDefined();
    // Sealed on the wire: the mediador holds every operation and can read none.
    const wire = rows.map((r) => r.payload).join("");
    expect(wire).not.toContain("Beatriz");
    expect(wire).not.toContain("LLA");

    // A second device, holding only the workspace key, reads the same record.
    const b = await secondDevice(rows, await workspaceKeyFromVault());

    const patients = b.record.select(patientList).get();
    expect(patients.map((p) => p.name)).toEqual(["Beatriz Teste"]);
    const patientId = patients[0]?.id ?? "";
    expect(b.record.select(patientList).get()[0]).toMatchObject({
      name: "Beatriz Teste",
      diagnosis: "LLA",
    });

    const sessions = b.record.select(sessionList(patientId)).get();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ date: SESSION_DATE, mucositisGrade: 2 });

    const detail = b.record.select(sessionDetail(sessions[0]?.id ?? "")).get();
    expect(detail?.header.payload).toMatchObject({
      date: SESSION_DATE,
      practitioner: "Ana Carolina",
    });
  }, 60_000);
});

/**
 * The other end of the same composition: a device the team withdrew learns of it
 * on its next sync, and the app it is running has to stop being usable.
 */
describe("a device the team withdrew", () => {
  it("clears what it held and says so, rather than landing on a login screen", async () => {
    const mediador = fakeMediador();

    render(<App />);
    await userEvent.type(screen.getByLabelText("Seu nome"), "Ana Carolina");
    await userEvent.type(screen.getByLabelText("Senha"), PASSWORD);
    await userEvent.type(screen.getByLabelText("Confirmar senha"), PASSWORD);
    await userEvent.click(screen.getByRole("button", { name: "Criar acesso" }));
    expect(await screen.findByText("Ana Carolina", {}, { timeout: 20_000 })).toBeDefined();
    expect(readVault()).toBeDefined();

    mediador.withdraw();
    fireEvent(window, new Event("focus"));

    expect(
      await screen.findByRole("heading", { name: "Acesso retirado" }, { timeout: 20_000 }),
    ).toBeDefined();
    // The sealed records go, so the password that opened them opens nothing.
    await waitFor(() => expect(readVault()).toBeUndefined());
    // The id stays: a device that forgot it could register again as a new one.
    expect(localStorage.getItem("oncolight.replica.id")).not.toBeNull();
  }, 60_000);
});
