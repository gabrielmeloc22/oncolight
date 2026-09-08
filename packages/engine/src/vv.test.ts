import { describe, expect, it } from "vitest";
import { bump, compareVV, EMPTY_VV, joinVV } from "./vv.js";

describe("bump", () => {
  it("starts at 1", () => {
    expect(bump(EMPTY_VV, "a")).toEqual({ a: 1 });
  });

  it("does not mutate the input", () => {
    const vv = { a: 1 };
    bump(vv, "a");
    expect(vv).toEqual({ a: 1 });
  });
});

describe("joinVV", () => {
  it("is the point-wise maximum", () => {
    expect(joinVV({ a: 2, b: 1 }, { a: 1, c: 5 })).toEqual({ a: 2, b: 1, c: 5 });
  });

  it("is commutative", () => {
    const a = { a: 2, b: 1 };
    const b = { a: 1, c: 5 };
    expect(joinVV(a, b)).toEqual(joinVV(b, a));
  });

  it("is idempotent", () => {
    const a = { a: 2, b: 1 };
    expect(joinVV(a, a)).toEqual(a);
  });
});

describe("compareVV", () => {
  it("detects being before", () => {
    expect(compareVV({ a: 1 }, { a: 2 })).toBe("before");
  });

  it("detects being after", () => {
    expect(compareVV({ a: 2 }, { a: 1 })).toBe("after");
  });

  it("detects equality, ignoring absent zeros", () => {
    expect(compareVV({ a: 1 }, { a: 1, b: 0 })).toBe("equal");
  });

  it("detects concurrency", () => {
    expect(compareVV({ a: 1 }, { b: 1 })).toBe("concurrent");
  });

  it("detects concurrency with partial overlap", () => {
    expect(compareVV({ a: 2, b: 1 }, { a: 1, b: 2 })).toBe("concurrent");
  });
});
