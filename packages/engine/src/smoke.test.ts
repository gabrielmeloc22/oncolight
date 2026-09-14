import { describe, expect, it } from "vitest";
import { VERSION } from "./index.js";

describe("engine", () => {
  it("loads outside the browser", () => {
    expect(VERSION).toBe("0.0.0");
    expect("window" in globalThis).toBe(false);
  });
});
