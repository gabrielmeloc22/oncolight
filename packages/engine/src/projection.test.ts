import { describe, expect, it, vi } from "vitest";
import type { AmendmentBody, AmendmentOp, AttributeOp, EventOp, Op } from "./op.js";
import {
  attributesOf,
  createStore,
  entitiesOf,
  eventsOf,
  groupByScope,
  retractedIds,
  UNRESOLVED,
} from "./projection.js";
import type { Schema } from "./schema.js";

const schema: Schema = {
  entities: {
    patient: {
      fields: {
        name: { kind: "attribute" },
        status: {
          kind: "state",
          absorbing: ["deceased"],
          reversible: ["in_treatment", "completed"],
        },
      },
    },
  },
};

function attr(
  id: string,
  replica: string,
  vv: Record<string, number>,
  entityId: string,
  field: string,
  value: unknown,
): AttributeOp {
  return {
    type: "attribute",
    id: id as never,
    entity: { kind: "patient", id: entityId },
    scope: entityId,
    field,
    value,
    actor: "actor" as never,
    replica: replica as never,
    vv,
    at: 0,
  };
}

function amend(
  id: string,
  replica: string,
  vv: Record<string, number>,
  entityId: string,
  target: string,
  payload: AmendmentBody,
): AmendmentOp {
  return {
    type: "amendment",
    id: id as never,
    entity: { kind: "patient", id: entityId },
    scope: entityId,
    target: target as never,
    payload,
    actor: "actor" as never,
    replica: replica as never,
    vv,
    at: 0,
  };
}

function ev(
  id: string,
  replica: string,
  vv: Record<string, number>,
  kind: string,
  entityId: string,
  scope: string,
  payload: Record<string, unknown>,
): EventOp {
  return {
    type: "event",
    id: id as never,
    entity: { kind, id: entityId },
    scope,
    payload,
    actor: "actor" as never,
    replica: replica as never,
    vv,
    at: 0,
  };
}

describe("createStore", () => {
  it("delivers the current value and notifies subscribers", () => {
    const { store, set } = createStore(1);
    const listener = vi.fn();
    store.subscribe(listener);
    set(2);
    expect(store.get()).toBe(2);
    expect(listener).toHaveBeenCalledWith(2);
  });

  it("unsubscribing stops notifications", () => {
    const { store, set } = createStore(1);
    const listener = vi.fn();
    store.subscribe(listener)();
    set(2);
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("attributesOf", () => {
  it("resolves each field through the class declared in the schema", () => {
    const ops: Op[] = [
      attr("1", "a", { a: 1 }, "p1", "name", "Ana"),
      attr("2", "a", { a: 2 }, "p1", "name", "Ana Beatriz"),
      attr("3", "a", { a: 3 }, "p1", "status", "deceased"),
      attr("4", "b", { b: 1 }, "p1", "status", "in_treatment"),
    ];
    expect(attributesOf(ops, { kind: "patient", id: "p1" }, schema)).toEqual({
      name: "Ana Beatriz",
      status: "deceased",
    });
  });

  it("ignores operations from another entity", () => {
    const ops: Op[] = [
      attr("1", "a", { a: 1 }, "p1", "name", "Ana"),
      attr("2", "a", { a: 2 }, "p2", "name", "Lucas"),
    ];
    expect(attributesOf(ops, { kind: "patient", id: "p1" }, schema)).toEqual({ name: "Ana" });
  });

  it("does not depend on operation order", () => {
    const ops: Op[] = [
      attr("1", "a", { a: 1 }, "p1", "name", "Ana"),
      attr("2", "a", { a: 2 }, "p1", "name", "Ana Beatriz"),
    ];
    const target = { kind: "patient", id: "p1" };
    expect(attributesOf([...ops].reverse(), target, schema)).toEqual(
      attributesOf(ops, target, schema),
    );
  });

  it("a retracted attribute does not win; the previous value shows instead", () => {
    const target = { kind: "patient", id: "p1" };
    const ops: Op[] = [
      attr("1", "a", { a: 1 }, "p1", "name", "Ana"),
      attr("2", "a", { a: 2 }, "p1", "name", "Ana Beatriz"),
      amend("3", "a", { a: 3 }, "p1", "2", { retracts: { reason: "erro de digitação" } }),
    ];
    expect(attributesOf(ops, target, schema)).toEqual({ name: "Ana" });
  });

  it("a retracted attribute that was the only one for its field makes the field absent", () => {
    const target = { kind: "patient", id: "p1" };
    const ops: Op[] = [
      attr("1", "a", { a: 1 }, "p1", "name", "Ana"),
      amend("2", "a", { a: 2 }, "p1", "1", { retracts: { reason: "lançado no paciente errado" } }),
    ];
    expect(attributesOf(ops, target, schema)).toEqual({});
  });

  it("a replaces amendment changes the displayed value", () => {
    const target = { kind: "patient", id: "p1" };
    const ops: Op[] = [
      attr("1", "a", { a: 1 }, "p1", "name", "Ana"),
      amend("2", "a", { a: 2 }, "p1", "1", { replaces: { value: "Ana Correta" } }),
    ];
    expect(attributesOf(ops, target, schema)).toEqual({ name: "Ana Correta" });
  });

  it("two competing amendments on one operation resolve deterministically regardless of input order", () => {
    const target = { kind: "patient", id: "p1" };
    const base = attr("1", "a", { a: 1 }, "p1", "name", "Ana");
    const x = amend("2", "x", { x: 1 }, "p1", "1", { replaces: { value: "Valor X" } });
    const y = amend("3", "y", { y: 1 }, "p1", "1", { replaces: { value: "Valor Y" } });
    const forward = attributesOf([base, x, y], target, schema);
    const backward = attributesOf([base, y, x], target, schema);
    expect(forward).toEqual(backward);
    expect(forward.name).toBe("Valor Y");
  });

  it("an amendment on a status operation cannot bypass the absorbing-state lattice", () => {
    const target = { kind: "patient", id: "p1" };
    const ops: Op[] = [
      attr("1", "a", { a: 1 }, "p1", "status", "deceased"),
      attr("2", "b", { b: 1 }, "p1", "status", "completed"),
      amend("3", "a", { a: 2 }, "p1", "1", { replaces: { value: "in_treatment" } }),
    ];
    const status = attributesOf(ops, target, schema).status;
    expect(["in_treatment", "completed"]).toContain(status);
  });

  it("a replaces amendment to a value the schema does not declare surfaces as unresolved, not absent", () => {
    const target = { kind: "patient", id: "p1" };
    const ops: Op[] = [
      attr("1", "a", { a: 1 }, "p1", "status", "in_treatment"),
      amend("2", "a", { a: 2 }, "p1", "1", { replaces: { value: "banana" } }),
    ];
    expect(attributesOf(ops, target, schema).status).toBe(UNRESOLVED);
  });

  it("a retraction targeting a replaces amendment disables it; the earlier value shows again", () => {
    const target = { kind: "patient", id: "p1" };
    const ops: Op[] = [
      attr("1", "a", { a: 1 }, "p1", "name", "Ana"),
      amend("2", "a", { a: 2 }, "p1", "1", { replaces: { value: "Ana Errada" } }),
      amend("3", "a", { a: 3 }, "p1", "2", { retracts: { reason: "emenda equivocada" } }),
    ];
    expect(attributesOf(ops, target, schema)).toEqual({ name: "Ana" });
  });

  it("an amendment made knowing a concurrent write beats it", () => {
    const target = { kind: "patient", id: "p1" };
    const A = attr("1", "a", { a: 1 }, "p1", "name", "A");
    const B = attr("2", "b", { a: 1, b: 1 }, "p1", "name", "B");

    // The correction's own causal position ({a:2}) is concurrent with B's, so B wins the tiebreak.
    const amendByA = amend("3", "a", { a: 2 }, "p1", "1", { replaces: { value: "C" } });
    expect(attributesOf([A, B, amendByA], target, schema).name).toBe("B");

    // The amendment's own position ({a:1,b:2}) dominates B's, so it wins despite targeting {a:1}.
    const amendByB = amend("4", "b", { a: 1, b: 2 }, "p1", "1", { replaces: { value: "D" } });
    expect(attributesOf([A, B, amendByB], target, schema).name).toBe("D");
  });

  it("keeps the amended operation's identity, not the amendment's", () => {
    const target = { kind: "patient", id: "p1" };
    // Resolves under the original op's id/replica ("5"/"m"), not the amendment's ("0"/"0").
    const original = attr("5", "m", { m: 1 }, "p1", "name", "Valor Original");
    const amendment = amend("0", "0", { m: 2 }, "p1", "5", {
      replaces: { value: "Valor Emendado" },
    });
    const concurrent = attr("9", "a", { a: 1 }, "p1", "name", "Valor Concorrente");

    expect(attributesOf([original, amendment, concurrent], target, schema).name).toBe(
      "Valor Emendado",
    );
  });
});

describe("eventsOf", () => {
  it("returns events of the requested kind within the scope", () => {
    const ops: Op[] = [
      ev("1", "a", { a: 1 }, "session", "s1", "p1", { data: "x" }),
      ev("2", "a", { a: 2 }, "session", "s2", "p1", { data: "y" }),
      ev("3", "a", { a: 3 }, "session", "s3", "p2", { data: "z" }),
      ev("4", "a", { a: 4 }, "instrument", "i1", "p1", { data: "w" }),
    ];
    expect(
      eventsOf(ops, "session", "p1")
        .map((e) => e.id)
        .sort(),
    ).toEqual(["1", "2"]);
  });

  it("excludes retracted events", () => {
    const ops: Op[] = [
      ev("1", "a", { a: 1 }, "session", "s1", "p1", { data: "x" }),
      amend("2", "a", { a: 2 }, "s1", "1", { retracts: { reason: "wrong patient" } }),
    ];
    expect(eventsOf(ops, "session", "p1")).toEqual([]);
  });

  it("applies a replacement to the event payload", () => {
    const original = ev("1", "a", { a: 1 }, "session", "s1", "p1", { dose: 1 });
    const ops: Op[] = [original, amend("2", "a", { a: 2 }, "s1", "1", { replaces: { dose: 1.5 } })];
    const [result] = eventsOf(ops, "session", "p1");
    expect(result?.payload).toEqual({ dose: 1.5 });
    expect(original.payload).toEqual({ dose: 1 });
  });

  it("a replacement merges into the payload rather than overwriting it", () => {
    const ops: Op[] = [
      ev("1", "a", { a: 1 }, "session", "s1", "p1", { dose: 1, site: "palato duro" }),
      amend("2", "a", { a: 2 }, "s1", "1", { replaces: { dose: 1.5 } }),
    ];
    const [result] = eventsOf(ops, "session", "p1");
    expect(result?.payload).toEqual({ dose: 1.5, site: "palato duro" });
  });

  it("a retracted amendment stops applying", () => {
    const ops: Op[] = [
      ev("1", "a", { a: 1 }, "session", "s1", "p1", { dose: 1 }),
      amend("2", "a", { a: 2 }, "s1", "1", { replaces: { dose: 1.5 } }),
      amend("3", "a", { a: 3 }, "s1", "2", { retracts: { reason: "wrong amendment" } }),
    ];
    const [result] = eventsOf(ops, "session", "p1");
    expect(result?.payload).toEqual({ dose: 1 });
  });

  it("competing amendments resolve deterministically regardless of order", () => {
    const base = ev("1", "a", { a: 1 }, "session", "s1", "p1", { dose: 1 });
    const x = amend("2", "x", { x: 1 }, "s1", "1", { replaces: { dose: 2 } });
    const y = amend("3", "y", { y: 1 }, "s1", "1", { replaces: { dose: 3 } });
    const forward = eventsOf([base, x, y], "session", "p1");
    const backward = eventsOf([base, y, x], "session", "p1");
    expect(forward).toEqual(backward);
    expect(forward[0]?.payload).toEqual({ dose: 3 });
  });

  it("does not mutate the input operations", () => {
    const original = ev("1", "a", { a: 1 }, "session", "s1", "p1", { dose: 1 });
    const ops: Op[] = [original, amend("2", "a", { a: 2 }, "s1", "1", { replaces: { dose: 1.5 } })];
    eventsOf(ops, "session", "p1");
    expect(original.payload).toEqual({ dose: 1 });
  });
});

describe("retractedIds", () => {
  it("two retractions targeting the same operation mark it retracted once, not twice", () => {
    const ops: Op[] = [
      attr("1", "a", { a: 1 }, "p1", "name", "Ana"),
      amend("2", "x", { x: 1 }, "p1", "1", { retracts: { reason: "duplicado" } }),
      amend("3", "y", { y: 1 }, "p1", "1", { retracts: { reason: "lançado errado" } }),
    ];
    const retracted = retractedIds(ops);
    expect(retracted.has("1" as never)).toBe(true);
    expect(retracted.size).toBe(1);
    expect(retracted.has("2" as never)).toBe(false);
    expect(retracted.has("3" as never)).toBe(false);
  });

  it("a retraction whose target is absent from the operation set is recorded without error", () => {
    const ops: Op[] = [
      amend("2", "a", { a: 1 }, "p1", "never-arrived", {
        retracts: { reason: "alvo ainda não recebido" },
      }),
    ];
    expect(() => retractedIds(ops)).not.toThrow();
    const retracted = retractedIds(ops);
    expect(retracted.has("never-arrived" as never)).toBe(true);
    expect(retracted.size).toBe(1);
  });
});

describe("entitiesOf", () => {
  it("lists distinct entities of the requested kind", () => {
    const ops: Op[] = [
      attr("1", "a", { a: 1 }, "p1", "name", "Ana"),
      attr("2", "a", { a: 2 }, "p1", "status", "in_treatment"),
      attr("3", "a", { a: 3 }, "p2", "name", "Lucas"),
    ];
    expect(
      entitiesOf(ops, "patient")
        .map((e) => e.id)
        .sort(),
    ).toEqual(["p1", "p2"]);
  });

  it("an entity exists because some operation references it, with no type to create it", () => {
    const ops: Op[] = [attr("1", "a", { a: 1 }, "p9", "name", "New")];
    expect(entitiesOf(ops, "patient")).toEqual([{ kind: "patient", id: "p9" }]);
  });
});

describe("groupByScope", () => {
  it("partitions the log, keeping each scope's operations in log order", () => {
    const ops: Op[] = [
      attr("1", "a", { a: 1 }, "p1", "name", "Ana"),
      attr("2", "a", { a: 2 }, "p2", "name", "Lucas"),
      attr("3", "a", { a: 3 }, "p1", "name", "Ana Maria"),
    ];
    const grouped = groupByScope(ops);
    expect([...grouped.keys()]).toEqual(["p1", "p2"]);
    expect(grouped.get("p1")).toEqual([ops[0], ops[2]]);
    expect(grouped.get("p2")).toEqual([ops[1]]);
    expect([...grouped.values()].flat()).toHaveLength(ops.length);
  });
});
