import type { PhotoPayload } from "@multi-class-crdt/schema-oncolight";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearDrafts, getBlob } from "../../../drafts/store.js";
import { Photos } from "./Photos.js";

/** Stands in for the canvas, which jsdom does not have, so capture is testable. */
const prepared = vi.fn();
vi.mock("../../../photos/prepare.js", () => ({ preparePhoto: (file: Blob) => prepared(file) }));

beforeEach(async () => {
  prepared.mockReset();
  await clearDrafts();
});

function fileOfSize(bytes: number, name = "foto.jpg"): File {
  return new File([new Uint8Array(bytes)], name, { type: "image/jpeg" });
}

describe("Photos", () => {
  it("stores the compressed photograph, never the one that came off the camera", async () => {
    const compressed = new Blob([new Uint8Array(300_000)], { type: "image/jpeg" });
    prepared.mockResolvedValue({ bytes: compressed, width: 1600, height: 1200 });
    const onChange = vi.fn();
    render(<Photos value={[]} onChange={onChange} />);

    // Four megabytes, which is an ordinary photograph from a phone.
    await userEvent.upload(screen.getByLabelText("Antes"), fileOfSize(4_000_000));

    // Capture is fired without being awaited, the way a file input hands it over.
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const [recorded] = onChange.mock.calls[0] as [readonly PhotoPayload[]];
    const photo = recorded?.[0];
    expect(photo).toMatchObject({ moment: "antes", width: 1600, height: 1200 });
    // The hash names what is stored, so the stored bytes must be the small ones.
    const stored = await getBlob(photo?.contentHash ?? "");
    expect(stored?.size).toBe(300_000);
  });

  it("hands the camera's own file over for compression, untouched", async () => {
    prepared.mockResolvedValue({ bytes: new Blob(["x"]), width: 10, height: 10 });
    render(<Photos value={[]} onChange={vi.fn()} />);
    const file = fileOfSize(4_000_000);

    await userEvent.upload(screen.getByLabelText("Depois"), file);

    expect(prepared).toHaveBeenCalledWith(file);
  });
});
