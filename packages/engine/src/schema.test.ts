import { describe, expect, it } from "vitest";
import type { Schema } from "./schema.js";
import { fieldClassOf, identityOf } from "./schema.js";

const s: Schema = {
  entities: {
    patient: {
      identity: { candidateKeys: ["recordNumber"] },
      fields: {
        name: { kind: "attribute" },
        status: {
          kind: "state",
          absorbing: ["deceased"],
          reversible: ["in_treatment", "completed"],
        },
      },
    },
    session: { fields: {} },
  },
};

describe("fieldClassOf", () => {
  it("finds a descriptive attribute", () => {
    expect(fieldClassOf(s, "patient", "name")).toEqual({ kind: "attribute" });
  });

  it("finds a state-machine field", () => {
    expect(fieldClassOf(s, "patient", "status")?.kind).toBe("state");
  });

  it("returns undefined for an undeclared field", () => {
    expect(fieldClassOf(s, "patient", "nonexistent")).toBeUndefined();
  });

  it("returns undefined for an undeclared entity", () => {
    expect(fieldClassOf(s, "ghost", "name")).toBeUndefined();
  });
});

describe("identityOf", () => {
  it("returns the entity's candidate keys", () => {
    expect(identityOf(s, "patient")).toEqual(["recordNumber"]);
  });

  it("returns undefined when the entity declares no identity", () => {
    expect(identityOf(s, "session")).toBeUndefined();
  });
});
