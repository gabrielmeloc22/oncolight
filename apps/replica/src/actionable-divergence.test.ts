import type { Divergence } from "@multi-class-crdt/engine";
import { describe, expect, it } from "vitest";
import { isActionableDivergence } from "./sync-context.js";

function value(kind: string, field: string): Divergence {
  return { kind: "value", entity: { kind, id: "e1" }, field, ops: ["op-1" as never] };
}

/**
 * Every screen that counts divergences filters through this, so the rules are
 * checked here rather than re-proven against each screen's own copy.
 */
describe("isActionableDivergence", () => {
  const cases: readonly (readonly [string, Divergence, boolean])[] = [
    ["a clinical field two people wrote differently", value("patient", "diagnosis"), true],
    // Permanently resolved by the schema: óbito absorbs, so no human decides it.
    ["a status field, already resolved by the record itself", value("patient", "status"), false],
    // Infrastructure, not a child's record.
    ["the actor registry", value("actor", "name"), false],
    ["a patient's content key", value("patientKey", "key"), false],
    // The status rule is about the field, not the kind — a session's own field still counts.
    ["a session field named status", value("session", "status"), false],
  ];

  for (const [name, divergence, actionable] of cases) {
    it(`${actionable ? "hands a human" : "keeps from a human"}: ${name}`, () => {
      expect(isActionableDivergence(divergence)).toBe(actionable);
    });
  }

  // Neither of the other two kinds carries a field, so the status rule must not
  // reach them by reading one that is not there.
  it("hands a human two competing corrections of the same operation", () => {
    expect(
      isActionableDivergence({
        kind: "correction",
        entity: { kind: "session", id: "s1" },
        target: "op-0" as never,
        ops: ["op-1" as never, "op-2" as never],
      }),
    ).toBe(true);
  });

  it("hands a human a disputed pair of records", () => {
    expect(
      isActionableDivergence({
        kind: "identity",
        entity: { kind: "patient", id: "p1" },
        other: { kind: "patient", id: "p2" },
        ops: ["op-1" as never, "op-2" as never],
      }),
    ).toBe(true);
  });
});
