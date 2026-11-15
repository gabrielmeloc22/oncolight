import { createEngine, memoryStore } from "@multi-class-crdt/engine";
import {
  createPatient,
  type PhotoPayload,
  schemaOncoLight,
} from "@multi-class-crdt/schema-oncolight";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearDrafts, getBlob, putBlob } from "../../../drafts/store.js";
import { EngineTestProvider } from "../../../engine-context.js";
import {
  commitWithKeys,
  createPatientCrypto,
  type PatientCrypto,
} from "../../../keys/workspace-keys.js";
import { Photos } from "./Photos.js";

/** Stands in for the canvas, which jsdom does not have, so capture is testable. */
const prepared = vi.fn();
vi.mock("../../../photos/prepare.js", () => ({ preparePhoto: (file: Blob) => prepared(file) }));

const WORKSPACE_KEY = btoa("w".repeat(32));
const COMPRESSED = new TextEncoder().encode("the compressed photograph");

let crypto: PatientCrypto;
let engine: Awaited<ReturnType<typeof createEngine>>;

beforeEach(async () => {
  prepared.mockReset();
  prepared.mockResolvedValue({ bytes: new Blob([COMPRESSED]), width: 1600, height: 1200 });
  await clearDrafts();
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:foto");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

  engine = await createEngine({
    store: memoryStore(),
    schema: schemaOncoLight,
    actor: "ana" as never,
    replica: "a" as never,
  });
  // Through commitWithKeys, so the patient has the content key its photographs are sealed with.
  await commitWithKeys(engine, WORKSPACE_KEY, createPatient("p1", { name: "Ana Beatriz" }));
  crypto = createPatientCrypto(engine.replication, WORKSPACE_KEY);
});

function mount(value: readonly PhotoPayload[], onChange = vi.fn(), withCrypto = true) {
  render(
    <EngineTestProvider engine={engine} crypto={withCrypto ? crypto : undefined}>
      <Photos patientId="p1" value={value} onChange={onChange} />
    </EngineTestProvider>,
  );
  return onChange;
}

function photoFile(): File {
  // Four megabytes, which is an ordinary photograph from a phone.
  return new File([new Uint8Array(4_000_000)], "foto.jpg", { type: "image/jpeg" });
}

describe("Photos", () => {
  it("seals the photograph before storing it, so what is at rest is not an image", async () => {
    const onChange = mount([]);

    await userEvent.upload(screen.getByLabelText("Antes"), photoFile());

    // Capture is fired without being awaited, the way a file input hands it over.
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const [recorded] = onChange.mock.calls[0] as [readonly PhotoPayload[]];
    const photo = recorded?.[0];
    expect(photo).toMatchObject({ moment: "antes", width: 1600, height: 1200 });

    const stored = await getBlob(photo?.contentHash ?? "");
    const atRest = new Uint8Array((await stored?.arrayBuffer()) ?? new ArrayBuffer(0));
    const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
    expect(decode(atRest)).not.toContain("compressed photograph");
    // And it is this patient's key that brings the photograph back.
    expect(decode(await crypto.open("p1", atRest))).toBe("the compressed photograph");
  });

  it("hands the camera's own file over for compression, untouched", async () => {
    const file = photoFile();
    mount([]);

    await userEvent.upload(screen.getByLabelText("Depois"), file);

    expect(prepared).toHaveBeenCalledWith(file);
  });

  it("shows a stored photograph by opening it with the patient's key", async () => {
    const sealed = await crypto.seal("p1", COMPRESSED);
    const contentHash = await putBlob(new Blob([sealed]));

    mount([{ moment: "antes", contentHash, width: 1600, height: 1200, capturedAt: 1 }]);

    const image = await screen.findByRole("img", { name: "Foto (Antes)" });
    expect(image.getAttribute("src")).toBe("blob:foto");
    // What the browser is handed is the photograph, not the sealed bytes.
    const [shown] = vi.mocked(URL.createObjectURL).mock.calls[0] ?? [];
    const bytes = await (shown as Blob).arrayBuffer();
    expect(new TextDecoder().decode(bytes)).toBe("the compressed photograph");
    expect((shown as Blob).type).toBe("image/jpeg");
  });

  it("says so for a photograph this device cannot open, rather than a broken image", async () => {
    const contentHash = await putBlob(new Blob([new Uint8Array(64)]));

    mount([{ moment: "antes", contentHash, width: 1600, height: 1200, capturedAt: 1 }]);

    expect(await screen.findByText("Não foi possível abrir")).toBeDefined();
  });

  it("still says a photograph is on another device when its bytes never arrived", async () => {
    const contentHash = "a".repeat(64);

    mount([{ moment: "depois", contentHash, width: 1600, height: 1200, capturedAt: 1 }]);

    expect(await screen.findByText("Registrada em outro aparelho")).toBeDefined();
  });

  it("stores nothing it could not seal, and says so", async () => {
    const onChange = mount([], vi.fn(), false);

    await userEvent.upload(screen.getByLabelText("Antes"), photoFile());

    expect(await screen.findByRole("alert")).toBeDefined();
    // A photograph nobody else could open is worse than one that was refused.
    expect(onChange).not.toHaveBeenCalled();
  });
});
