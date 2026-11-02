import { describe, expect, it } from "vitest";
import { type AuditNode, foldSessions } from "./PatientAudit.js";

function node(partial: Partial<AuditNode> & { opId: string }): AuditNode {
  return {
    kind: "assessment",
    type: "event",
    actor: "ana" as never,
    replica: "aparelho-1" as never,
    at: 1,
    retracted: false,
    summary: "Registro incluído",
    children: [],
    ...partial,
  } as AuditNode;
}

describe("foldSessions", () => {
  it("anchors the grouped row on the session's own entry, wherever it falls", () => {
    const folded = foldSessions([
      node({ opId: "a" as never, sessionId: "s1", kind: "assessment" }),
      node({ opId: "b" as never, sessionId: "s1", kind: "application" }),
      // Arrives last; the row must still point here, since this is what a
      // person recognises and what a retraction is offered from.
      node({ opId: "sess" as never, sessionId: "s1", kind: "session" }),
    ]);

    expect(folded).toHaveLength(1);
    expect(folded[0]?.opId).toBe("sess");
    expect(folded[0]?.grouped).toBe(3);
  });

  it("keeps separate sessions apart", () => {
    const folded = foldSessions([
      node({ opId: "s1-a" as never, sessionId: "s1", kind: "session" }),
      node({ opId: "s2-a" as never, sessionId: "s2", kind: "session" }),
      node({ opId: "s1-b" as never, sessionId: "s1" }),
    ]);

    expect(folded.map((n) => n.opId)).toEqual(["s1-a", "s2-a"]);
    expect(folded[0]?.grouped).toBe(2);
    expect(folded[1]?.grouped).toBe(1);
  });

  it("leaves an entry with no session, and a correction, on their own lines", () => {
    const folded = foldSessions([
      node({ opId: "field" as never, kind: "patient", field: "name" }),
      node({ opId: "sess" as never, sessionId: "s1", kind: "session" }),
      node({ opId: "fix" as never, sessionId: "s1", amends: "sess" as never }),
    ]);

    expect(folded.map((n) => n.opId)).toEqual(["field", "sess", "fix"]);
  });

  it("only calls the group retracted when every operation in it is", () => {
    const folded = foldSessions([
      node({ opId: "sess" as never, sessionId: "s1", kind: "session", retracted: true }),
      node({ opId: "kept" as never, sessionId: "s1", retracted: false }),
    ]);

    expect(folded[0]?.retracted).toBe(false);
  });
});
