import { UNANSWERED } from "@multi-class-crdt/schema-oncolight";
import { describe, expect, it, vi } from "vitest";
import { type Decoder, fitWithin, MAX_BYTES, preparePhoto } from "./prepare.js";

/** A blob of a stated size, standing in for what a canvas would encode. */
function ofSize(bytes: number): Blob {
  return new Blob([new Uint8Array(bytes)], { type: "image/jpeg" });
}

/**
 * A decoder with no browser behind it: it reports the dimensions it is told to
 * and hands back the sizes in `encoded`, one per attempt, so a test can say
 * what the quality ladder runs into.
 */
function fakeDecoder(
  width: number,
  height: number,
  encoded: readonly number[],
): { decode: Decoder; draws: { width: number; height: number; quality: number }[] } {
  const draws: { width: number; height: number; quality: number }[] = [];
  const decode: Decoder = async () => ({
    width,
    height,
    async draw(w, h, quality) {
      draws.push({ width: w, height: h, quality });
      return ofSize(encoded[Math.min(draws.length - 1, encoded.length - 1)] ?? 0);
    },
    close: () => {},
  });
  return { decode, draws };
}

describe("fitWithin", () => {
  it("brings the longest edge down to the limit, keeping the shape", () => {
    expect(fitWithin(4032, 3024, 1600)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(3024, 4032, 1600)).toEqual({ width: 1200, height: 1600 });
  });

  it("never enlarges a photograph that is already smaller", () => {
    expect(fitWithin(800, 600, 1600)).toEqual({ width: 800, height: 600 });
  });
});

describe("preparePhoto", () => {
  it("shrinks what a phone camera produces before anything else sees it", async () => {
    const { decode, draws } = fakeDecoder(4032, 3024, [400_000]);

    const prepared = await preparePhoto(ofSize(5_000_000), decode);

    expect(draws[0]).toMatchObject({ width: 1600, height: 1200 });
    expect(prepared.bytes.size).toBe(400_000);
    // The dimensions recorded are the ones actually stored, not the camera's.
    expect(prepared).toMatchObject({ width: 1600, height: 1200 });
  });

  it("stops at the first quality that fits, rather than degrading further", async () => {
    const { decode, draws } = fakeDecoder(4032, 3024, [500_000]);

    await preparePhoto(ofSize(5_000_000), decode);

    expect(draws).toHaveLength(1);
  });

  it("works the quality down until it fits what the mediador will take", async () => {
    const { decode, draws } = fakeDecoder(4032, 3024, [1_600_000, 1_200_000, 900_000]);

    const prepared = await preparePhoto(ofSize(9_000_000), decode);

    expect(prepared.bytes.size).toBeLessThanOrEqual(MAX_BYTES);
    expect(draws).toHaveLength(3);
    // Each attempt asks for less than the one before it.
    expect(draws.map((d) => d.quality)).toEqual([...draws.map((d) => d.quality)].sort().reverse());
  });

  it("keeps the smallest it managed when even the lowest quality is over", async () => {
    const { decode } = fakeDecoder(4032, 3024, [3_000_000, 2_000_000, 1_500_000, 1_400_000]);

    const prepared = await preparePhoto(ofSize(9_000_000), decode);

    // Still too big for the mediador, which will say so. Losing the photograph
    // here instead would be the worse answer.
    expect(prepared.bytes.size).toBe(1_400_000);
  });

  it("keeps the photograph it was handed when re-encoding would grow it", async () => {
    const original = ofSize(40_000);
    const { decode } = fakeDecoder(300, 200, [52_000]);

    const prepared = await preparePhoto(original, decode);

    expect(prepared.bytes).toBe(original);
    expect(prepared).toMatchObject({ width: 300, height: 200 });
  });

  it("keeps bytes that will not decode, rather than losing the photograph", async () => {
    const original = ofSize(1234);
    const decode: Decoder = async () => undefined;

    const prepared = await preparePhoto(original, decode);

    expect(prepared.bytes).toBe(original);
    expect(prepared).toMatchObject({ width: UNANSWERED, height: UNANSWERED });
  });

  it("keeps the photograph when the canvas itself fails mid-encode", async () => {
    const original = ofSize(5_000_000);
    const decode: Decoder = async () => ({
      width: 4032,
      height: 3024,
      draw: () => Promise.reject(new Error("no 2d context")),
      close: () => {},
    });

    const prepared = await preparePhoto(original, decode);

    expect(prepared.bytes).toBe(original);
  });

  it("closes the decoded image however it turns out", async () => {
    const close = vi.fn();
    const decode: Decoder = async () => ({
      width: 100,
      height: 100,
      draw: () => Promise.reject(new Error("nope")),
      close,
    });

    await preparePhoto(ofSize(10), decode);

    expect(close).toHaveBeenCalledTimes(1);
  });
});
