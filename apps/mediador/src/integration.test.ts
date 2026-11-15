import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  amend,
  createEngine,
  type Engine,
  memoryStore,
  type Op,
  type OpDraft,
  type OpId,
  WORKSPACE,
} from "@multi-class-crdt/engine";
import {
  open as envelopeOpen,
  seal as envelopeSeal,
  generateKey,
  type Keys,
  type Sealed,
  wrapKey,
} from "@multi-class-crdt/envelope";
import { type CursorStore, createExchange, type VersionVector } from "@multi-class-crdt/exchange";
import {
  amendSession,
  blankApplication,
  blankSessionDraft,
  changeStatus,
  createPatient,
  distributeKey,
  LASER_SITES,
  patientAudit,
  patientList,
  patientProfile,
  recordSession,
  type SessionDraft,
  schemaOncoLight,
  sessionDetail,
  sessionList,
  updatePatient,
} from "@multi-class-crdt/schema-oncolight";
import { describe, expect, it, vi } from "vitest";

/**
 * Sites a session starts with here. A draft now begins with none, because the
 * form adds the sites actually irradiated; these cases need several present.
 */
function seededApplications() {
  return LASER_SITES.map(blankApplication);
}

import { openBlobs } from "./blobs.js";
import { type Db, openDb } from "./db.js";
import { handle } from "./handle.js";
import { boot, MAX_BODY_BYTES } from "./server.js";

/** Two real replicas exchange operations through a real mediador, calling
 * `handle()` directly. CRDT-replica identity ("a"/"b") and mediador-auth
 * identity are orthogonal: both replicas share one bearer token. */

const BASE = "https://mediador.local";

// No photographs cross this suite; the store exists so the router has one.
const blobs = openBlobs(mkdtempSync(join(tmpdir(), "oncolight-integration-")));

function directFetch(db: Db): typeof globalThis.fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    return handle(new Request(input, init), db, blobs);
  }) as typeof globalThis.fetch;
}

async function registerReplica(db: Db, replicaId: string): Promise<string> {
  const res = await handle(
    new Request(`${BASE}/replicas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ replicaId }),
    }),
    db,
    blobs,
  );
  const body = (await res.json()) as { token: string };
  return body.token;
}

type TestKeys = {
  readonly keys: Keys;
  /** Distribution drafts for any scope in `drafts` with no key yet, to prefix them. */
  readonly distributeFor: (drafts: readonly OpDraft[]) => Promise<OpDraft[]>;
};

/**
 * One workspace key and a content key per patient, held here rather than
 * derived from the log. Delivery order and the same-page harvest are pinned in
 * the replica's own suite, where the composer that does them lives; what these
 * tests prove is that the bytes crossing the mediador are real ciphertext.
 */
async function testKeys(): Promise<TestKeys> {
  const workspace = await generateKey();
  const content = new Map<string, CryptoKey>();
  return {
    keys: { workspace, content: (scope) => content.get(scope) },
    async distributeFor(drafts) {
      const fresh = [...new Set(drafts.map((d) => d.scope))].filter(
        (scope) => scope !== WORKSPACE && !content.has(scope),
      );
      const out: OpDraft[] = [];
      for (const scope of fresh) {
        const key = await generateKey();
        content.set(scope, key);
        out.push(...distributeKey(scope, await wrapKey(key, workspace)));
      }
      return out;
    },
  };
}

// The distribution op carries the content key, so it opens with one everybody already has.
function sealedWithFor(op: Op): "workspace" | "content" {
  return op.entity.kind === "patientKey" || op.scope === WORKSPACE ? "workspace" : "content";
}

function cryptoFor(keys: Keys) {
  return {
    seal: async (op: Op): Promise<string> =>
      JSON.stringify(await envelopeSeal(op, keys, 0, sealedWithFor(op))),
    open: async (payload: string): Promise<Op | { readonly unreadable: true }> => {
      try {
        const opened = await envelopeOpen(JSON.parse(payload) as Sealed, keys);
        return opened.ok ? opened.op : { unreadable: true };
      } catch {
        return { unreadable: true };
      }
    },
  };
}

/** A workspace key nobody in the log ever distributed under. */
async function strangerKeys(): Promise<Keys> {
  return { workspace: await generateKey(), content: () => undefined };
}

function memoryCursors(): CursorStore {
  let state: { lastPublishedVV: VersionVector; lastMark: number; lastTombstoneMark: number } = {
    lastPublishedVV: {},
    lastMark: 0,
    lastTombstoneMark: 0,
  };
  return {
    async read() {
      return state;
    },
    async write(next) {
      state = next;
    },
  };
}

async function replicaEngine(replica: string, tk: TestKeys): Promise<Engine> {
  const engine = await createEngine({
    store: memoryStore(),
    schema: schemaOncoLight,
    actor: "clinico" as never,
    replica: replica as never,
  });
  // The same wrapping the app puts around commit, so a patient's key always
  // lands at a lower sequence than the clinical writes it unlocks.
  return {
    ...engine,
    record: {
      ...engine.record,
      commit: async (drafts) =>
        engine.record.commit([...(await tk.distributeFor(drafts)), ...drafts]),
    },
  };
}

function exchangeFor(
  engine: Engine,
  token: string,
  fetchImpl: typeof globalThis.fetch,
  keys: Keys,
) {
  return createExchange({
    replication: engine.replication,
    cursors: memoryCursors(),
    token,
    baseUrl: BASE,
    ...cryptoFor(keys),
    fetch: fetchImpl,
  });
}

// Maps notes' written values to op ids, since Divergence.ops carries only ids.
function notesOpIdsByValue(engine: Engine, patientId: string): Map<string, OpId> {
  const byValue = new Map<string, OpId>();
  for (const op of engine.record.history({ kind: "patient", id: patientId }).get()) {
    if (op.type === "attribute" && op.field === "notes") byValue.set(op.value as string, op.id);
  }
  return byValue;
}

// Filled from blankSessionDraft()'s keys, so a new field is covered automatically.
function fullSessionDraft(): SessionDraft {
  const base = blankSessionDraft();
  return {
    ...base,
    header: {
      date: "2026-09-01",
      practitioner: "Marina Gonçalves de Albuquerque",
      complaint: "Dor ao engolir, pior pela manhã; recusa alimentação sólida há três dias.",
      indication: "tratamento",
      acceptability: "boa",
      oralHygiene: "Escovação supervisionada 2x ao dia, bochecho com solução salina.",
      notes: "Acompanhante relata piora após a última sessão de quimioterapia.",
    },
    oag: {
      ...base.oag,
      scores: Object.fromEntries(
        Object.keys(base.oag.scores).map((key) => [key, 2 as const]),
      ) as typeof base.oag.scores,
      notes: "Saliva espessa, mucosa jugal hiperemiada bilateralmente.",
    },
    chimes: {
      ...base.chimes,
      answers: Object.fromEntries(
        Object.keys(base.chimes.answers).map((key) => [key, 3]),
      ) as typeof base.chimes.answers,
      tookMedication: true,
      medicationForMouthPain: true,
      adultSeesSore: "sim",
    },
    lesions: {
      ...base.lesions,
      fundamental: ["ulcera", "eritema"],
      other: "Descamação em lábio inferior",
      mucositisGrade: 3 as const,
      description: "Úlcera de 8mm em mucosa jugal direita, bordas irregulares, fundo fibrinoso.",
    },
    generalSigns: {
      ...base.generalSigns,
      signs: Object.fromEntries(
        Object.keys(base.generalSigns.signs).map((key) => [
          key,
          { state: "alterado" as const, notes: "Observado durante a sessão." },
        ]),
      ) as typeof base.generalSigns.signs,
    },
    applications: seededApplications().map((a) => ({
      ...a,
      points: 4,
      doseJoules: 2,
      technique: "continuo" as const,
      laser: "vermelho_660" as const,
      targetLesion: "Úlcera em mucosa jugal D",
      notes: "Aplicação sem intercorrências.",
    })),
    hematology: {
      ...base.hematology,
      baselineDate: "2026-08-28",
      postChemoDate: "2026-09-01",
      values: Object.fromEntries(
        Object.keys(base.hematology.values).map((key) => [
          key,
          { baseline: "12.400", postChemo: "3.100" },
        ]),
      ) as typeof base.hematology.values,
    },
    photos: [
      {
        moment: "antes" as const,
        contentHash: "9f2b4c8e1a7d5f306b2c9e4a8d1f7b3c5e9a2d6f4b8c1e7a3d5f9b2c6e4a8d10",
        width: 1920,
        height: 1080,
        capturedAt: 1_772_000_000_000,
      },
      {
        moment: "depois" as const,
        contentHash: "1a7d5f306b2c9e4a8d1f7b3c5e9a2d6f4b8c1e7a3d5f9b2c6e4a8d109f2b4c8e",
        width: 1920,
        height: 1080,
        capturedAt: 1_772_000_060_000,
      },
    ],
  };
}

const DEMO_MARKER = "Demonstração";

function richPatientFields(index: number): Record<string, string> {
  return {
    name: `Ana Beatriz Nascimento de Carvalho ${DEMO_MARKER}`,
    recordNumber: `2026-${String(index).padStart(5, "0")}`,
    diagnosis: "Leucemia linfoblástica aguda de células B, alto risco",
    birthDate: "2015-03-14",
    treatmentStart: "2026-01-09",
    region: "Sudeste",
    city: "São João del-Rei",
    companion: "Mãe — Luciana Nascimento",
    kinship: "Mãe",
    notes: "Paciente em protocolo de indução; acompanhamento odontológico semanal.",
  };
}

describe("two replicas through the real mediador (handle() direct, no socket)", () => {
  it("two replicas converge through a real mediador", async () => {
    const db = openDb(":memory:");
    const fetchImpl = directFetch(db);
    const token = await registerReplica(db, "workspace-device");

    const tk = await testKeys();
    const a = await replicaEngine("a", tk);
    const b = await replicaEngine("b", tk);
    const exA = exchangeFor(a, token, fetchImpl, tk.keys);
    const exB = exchangeFor(b, token, fetchImpl, tk.keys);

    await a.record.commit(
      createPatient("p1", {
        name: "Ana Beatriz",
        recordNumber: "0001",
        diagnosis: "Leucemia linfoblástica aguda",
      }),
    );
    const draftsA = recordSession("p1", {
      ...blankSessionDraft(),
      header: { ...blankSessionDraft().header, date: "2026-09-01", practitioner: "Marina" },
    });
    await a.record.commit(draftsA);
    const sessionIdA = draftsA.find((d) => d.entity.kind === "session")?.entity.id;
    if (!sessionIdA) throw new Error("expected recordSession to emit a session event");
    await a.record.commit(updatePatient("p1", { notes: "nota-a" }));

    // "b" edits the same attribute with none of "a"'s writes seen — genuinely concurrent.
    const draftsB = recordSession("p1", {
      ...blankSessionDraft(),
      header: { ...blankSessionDraft().header, date: "2026-09-03", practitioner: "Marina" },
    });
    await b.record.commit(draftsB);
    const sessionIdB = draftsB.find((d) => d.entity.kind === "session")?.entity.id;
    if (!sessionIdB) throw new Error("expected recordSession to emit a session event");
    await b.record.commit(updatePatient("p1", { notes: "nota-b" }));

    // Different publish/pull order on each side: "a" publishes then pulls, "b" pulls then publishes.
    const publishA = await exA.publish();
    expect(publishA.published).toBeGreaterThan(0);

    const pullB = await exB.requestSince();
    const divergenceOnB = pullB.divergences.find(
      (d) =>
        d.kind === "value" &&
        d.entity.kind === "patient" &&
        d.entity.id === "p1" &&
        d.field === "notes",
    );
    expect(divergenceOnB).toBeDefined();
    // Divergence.ops is [winner, ...concurrent]; breakTie orders by replica id, so "b" beats "a".
    const notesOnB = notesOpIdsByValue(b, "p1");
    expect([...notesOnB.keys()].sort()).toEqual(["nota-a", "nota-b"]);
    expect(divergenceOnB?.ops).toEqual([notesOnB.get("nota-b"), notesOnB.get("nota-a")]);

    const publishB = await exB.publish();
    expect(publishB.published).toBeGreaterThan(0);

    const pullA = await exA.requestSince();
    const divergenceOnA = pullA.divergences.find(
      (d) =>
        d.kind === "value" &&
        d.entity.kind === "patient" &&
        d.entity.id === "p1" &&
        d.field === "notes",
    );
    expect(divergenceOnA).toBeDefined();
    const notesOnA = notesOpIdsByValue(a, "p1");
    expect(divergenceOnA?.ops).toEqual([notesOnA.get("nota-b"), notesOnA.get("nota-a")]);
    expect(divergenceOnA?.ops).toEqual(divergenceOnB?.ops);

    expect(a.record.select(patientList).get()).toEqual(b.record.select(patientList).get());
    expect(a.record.select(patientProfile("p1")).get()).toEqual(
      b.record.select(patientProfile("p1")).get(),
    );
    expect(a.record.select(sessionList("p1")).get()).toEqual(
      b.record.select(sessionList("p1")).get(),
    );
    expect(a.record.select(sessionDetail(sessionIdA)).get()).toEqual(
      b.record.select(sessionDetail(sessionIdA)).get(),
    );
    expect(a.record.select(sessionDetail(sessionIdB)).get()).toEqual(
      b.record.select(sessionDetail(sessionIdB)).get(),
    );
    expect(a.record.select(patientAudit("p1")).get()).toEqual(
      b.record.select(patientAudit("p1")).get(),
    );

    const profile = a.record.select(patientProfile("p1")).get();
    expect(profile?.sessions).toBe(2);
    expect(profile?.notes).toBe("nota-b");
  });

  it("a death recorded on one replica survives a concurrent discharge on the other", async () => {
    const db = openDb(":memory:");
    const fetchImpl = directFetch(db);
    const token = await registerReplica(db, "workspace-device");

    const tk = await testKeys();
    const a = await replicaEngine("a", tk);
    const b = await replicaEngine("b", tk);
    const exA = exchangeFor(a, token, fetchImpl, tk.keys);
    const exB = exchangeFor(b, token, fetchImpl, tk.keys);

    await a.record.commit(createPatient("p1", { name: "Bento Carvalho", recordNumber: "0002" }));
    await a.record.commit(changeStatus("p1", "in_treatment"));
    await exA.publish();
    await exB.requestSince();
    expect(b.record.select(patientProfile("p1")).get()?.status).toBe("in_treatment");

    await a.record.commit(changeStatus("p1", "deceased"));
    await exA.publish();

    // "b" pulls the death before writing a status that would revive the patient — LWW would let it win.
    await exB.requestSince();
    expect(b.record.select(patientProfile("p1")).get()?.status).toBe("deceased");
    await b.record.commit(changeStatus("p1", "in_treatment"));
    await exB.publish();

    await exA.requestSince();

    // Once death is in the log, nothing projects anything else, regardless of arrival order.
    expect(a.record.select(patientProfile("p1")).get()?.status).toBe("deceased");
    expect(b.record.select(patientProfile("p1")).get()?.status).toBe("deceased");
    expect(
      a.record
        .select(patientList)
        .get()
        .find((p) => p.id === "p1")?.status,
    ).toBe("deceased");
    expect(
      b.record
        .select(patientList)
        .get()
        .find((p) => p.id === "p1")?.status,
    ).toBe("deceased");
  });

  // PULL_LIMIT (500) bounds a page; requestSince() must still catch up fully in one call.
  it("requestSince() drains a backlog larger than one page (PULL_LIMIT) in a single call", async () => {
    const db = openDb(":memory:");
    const fetchImpl = directFetch(db);
    const token = await registerReplica(db, "workspace-device");

    const tk = await testKeys();
    const a = await replicaEngine("a", tk);
    const b = await replicaEngine("b", tk);
    const exA = exchangeFor(a, token, fetchImpl, tk.keys);

    // Each patient costs a create op and the key op that unlocks it, so this is
    // over two full pages of backlog.
    const PATIENTS = 501;
    const drafts = [];
    for (let i = 0; i < PATIENTS; i++) {
      drafts.push(...createPatient(`p${i}`, { name: `Paciente ${i}` }));
    }
    await a.record.commit(drafts);

    const BACKLOG = a.replication.export({}).length;
    expect(BACKLOG).toBe(PATIENTS * 2);

    const published = await exA.publish();
    expect(published.published).toBe(BACKLOG);

    const onePage = await handle(
      new Request(`${BASE}/log?since=0`, { headers: { Authorization: `Bearer ${token}` } }),
      db,
      blobs,
    );
    const onePageRows = (await onePage.json()) as readonly unknown[];
    expect(onePageRows).toHaveLength(500);

    const fetchSpy = vi.fn(fetchImpl);
    const exB = exchangeFor(b, token, fetchSpy, tk.keys);

    const result = await exB.requestSince();

    expect(result.applied).toBe(BACKLOG);
    expect(result.duplicates).toBe(0);
    // Three data pages (500 + 500 + 2) plus the empty page that terminates the drain.
    // A pull also drains the erasure list, which is not what this is counting.
    const logPulls = fetchSpy.mock.calls.filter(([url]) => String(url).includes("/log"));
    expect(logPulls).toHaveLength(4);

    expect(b.record.select(patientList).get()).toHaveLength(PATIENTS);
    expect(b.record.select(patientList).get()).toEqual(a.record.select(patientList).get());
  });

  it("stores nothing that names the patient any operation concerns", async () => {
    const db = openDb(":memory:");
    const fetchImpl = directFetch(db);
    const token = await registerReplica(db, "workspace-device");

    const tk = await testKeys();
    const a = await replicaEngine("a", tk);
    await a.record.commit(createPatient("p1", { name: "Ana Beatriz", recordNumber: "0001" }));
    await exchangeFor(a, token, fetchImpl, tk.keys).publish();

    const rows = db.since(0, 1000);

    // Without this, an empty log would satisfy every assertion below.
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.payload).not.toContain("Ana Beatriz");
      expect(row.payload).not.toContain("0001");
      expect(row.payload).not.toContain("recordNumber");
    }
  });

  it("hands a stranger's workspace key nothing it can open", async () => {
    const db = openDb(":memory:");
    const fetchImpl = directFetch(db);
    const token = await registerReplica(db, "workspace-device");

    const tk = await testKeys();
    const a = await replicaEngine("a", tk);
    await a.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    await a.record.commit(recordSession("p1", fullSessionDraft()));
    await exchangeFor(a, token, fetchImpl, tk.keys).publish();

    const rows = db.since(0, 1000);
    const stranger = cryptoFor(await strangerKeys());
    const opened = await Promise.all(rows.map((row) => stranger.open(row.payload)));

    // Absent plaintext only proves encoding; a wrong key failing proves encryption.
    expect(rows.length).toBeGreaterThan(0);
    expect(opened.every((result) => "unreadable" in result)).toBe(true);
  });

  it("shows nothing to a replica that lacks the workspace key", async () => {
    const db = openDb(":memory:");
    const fetchImpl = directFetch(db);
    const token = await registerReplica(db, "workspace-device");

    const tk = await testKeys();
    const a = await replicaEngine("a", tk);
    await a.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
    await a.record.commit(recordSession("p1", fullSessionDraft()));
    await exchangeFor(a, token, fetchImpl, tk.keys).publish();

    const stranger = await replicaEngine("estranho", await testKeys());
    const result = await exchangeFor(
      stranger,
      token,
      fetchImpl,
      await strangerKeys(),
    ).requestSince();

    expect(result.applied).toBe(0);
    expect(result.unreadable).toBeGreaterThan(0);
    expect(stranger.record.select(patientList).get()).toHaveLength(0);
  });

  /** Round-trips every operation through the opaque SQLite BLOB — accented text is what would
   * break first. Exercises every operation type the schema logs, including amendments and
   * retractions. */
  it("a fresh replica rebuilds every projection from the mediador's log alone", async () => {
    const db = openDb(":memory:");
    const fetchImpl = directFetch(db);
    const token = await registerReplica(db, "workspace-device");

    const tk = await testKeys();
    const source = await replicaEngine("aparelho-1", tk);
    const exSource = exchangeFor(source, token, fetchImpl, tk.keys);

    await source.record.commit(
      createPatient("p1", {
        name: "Ana Beatriz",
        diagnosis: "Leucemia linfoblástica aguda",
        birthDate: "2015-01-01",
        recordNumber: "0001",
      }),
    );
    await source.record.commit(changeStatus("p1", "completed"));
    await source.record.commit(createPatient("p2", { name: "Bento Carvalho" }));

    const base = blankSessionDraft();
    const draft: SessionDraft = {
      ...base,
      header: { ...base.header, date: "2026-09-01", practitioner: "Marina" },
      oag: { ...base.oag, scores: { ...base.oag.scores, fala: 2 }, notes: "Saliva espessa" },
      lesions: {
        ...base.lesions,
        mucositisGrade: 2 as const,
        description: "Úlcera em mucosa jugal D",
      },
      applications: seededApplications().map((a, i) =>
        i === 0
          ? {
              ...a,
              points: 4,
              doseJoules: 2,
              technique: "continuo" as const,
              laser: "vermelho_660" as const,
            }
          : a,
      ),
    };
    const recordedDrafts = recordSession("p1", draft);
    await source.record.commit(recordedDrafts);
    const sessionId = recordedDrafts.find((d) => d.entity.kind === "session")?.entity.id;
    if (!sessionId) throw new Error("expected recordSession to emit a session event");

    const recordedDetail = source.record.select(sessionDetail(sessionId)).get();
    if (!recordedDetail) throw new Error("expected the recorded session to resolve");

    // Amends: date and lesions replaced, one application withdrawn,
    // another filled in.
    await source.record.commit(
      amendSession(sessionId, recordedDetail, {
        ...draft,
        header: { ...draft.header, date: "2026-09-02" },
        lesions: { ...draft.lesions, mucositisGrade: 4 as const },
        applications: draft.applications.map((a, i) => {
          if (i === 0) return blankApplication(a.site);
          if (i === 1) {
            return {
              ...a,
              points: 1,
              doseJoules: 2,
              technique: "varredura" as const,
              laser: "infravermelho_808" as const,
            };
          }
          return a;
        }),
      }),
    );

    // Recorded then retracted outright, to prove a retraction survives the
    // wire.
    const secondDrafts = recordSession("p1", {
      ...base,
      header: { ...base.header, date: "2026-09-05", practitioner: "Marina" },
    });
    await source.record.commit(secondDrafts);
    const secondSessionId = secondDrafts.find((d) => d.entity.kind === "session")?.entity.id;
    if (!secondSessionId) throw new Error("expected recordSession to emit a session event");
    const secondSessionOp = source.replication
      .export({})
      .find((op) => op.entity.kind === "session" && op.entity.id === secondSessionId);
    if (!secondSessionOp) throw new Error("expected the second session event to be in the log");
    await source.record.commit([
      amend({ kind: "session", id: secondSessionId }, "p1", secondSessionOp.id, {
        retracts: { reason: "Sessão registrada no paciente errado." },
      }),
    ]);

    const wholeLog = source.replication.export({});
    const published = await exSource.publish();
    expect(published.published).toBe(wholeLog.length);

    // Never called `commit`; everything it knows came from the mediador.
    const fresh = await replicaEngine("aparelho-2", tk);
    const exFresh = exchangeFor(fresh, token, fetchImpl, tk.keys);
    const pulled = await exFresh.requestSince();

    expect(pulled.applied).toBe(wholeLog.length);
    expect(pulled.duplicates).toBe(0);
    expect(pulled.gaps).toEqual({});
    // Nothing here is concurrent, so any divergence would be a false alarm.
    expect(pulled.divergences).toEqual([]);

    expect(fresh.record.select(patientList).get()).toEqual(source.record.select(patientList).get());
    expect(fresh.record.select(patientProfile("p1")).get()).toEqual(
      source.record.select(patientProfile("p1")).get(),
    );
    expect(fresh.record.select(patientProfile("p2")).get()).toEqual(
      source.record.select(patientProfile("p2")).get(),
    );
    expect(fresh.record.select(sessionList("p1")).get()).toEqual(
      source.record.select(sessionList("p1")).get(),
    );
    expect(fresh.record.select(sessionDetail(sessionId)).get()).toEqual(
      source.record.select(sessionDetail(sessionId)).get(),
    );
    expect(fresh.record.select(sessionDetail(secondSessionId)).get()).toEqual(
      source.record.select(sessionDetail(secondSessionId)).get(),
    );
    expect(fresh.record.select(patientAudit("p1")).get()).toEqual(
      source.record.select(patientAudit("p1")).get(),
    );
    expect(fresh.record.select(patientAudit("p2")).get()).toEqual(
      source.record.select(patientAudit("p2")).get(),
    );

    const profile = fresh.record.select(patientProfile("p1")).get();
    expect(profile).toMatchObject({
      name: "Ana Beatriz",
      diagnosis: "Leucemia linfoblástica aguda",
      birthDate: "2015-01-01",
      recordNumber: "0001",
      status: "completed",
      sessions: 1,
    });

    const summaries = fresh.record.select(sessionList("p1")).get();
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      id: sessionId,
      date: "2026-09-02",
      mucositisGrade: 4,
      predominantLaser: "infravermelho_808",
      applicationCount: 1,
    });

    const detail = fresh.record.select(sessionDetail(sessionId)).get();
    expect(detail?.header.payload).toMatchObject({ date: "2026-09-02" });
    expect(detail?.applications.map((a) => a.payload.site)).not.toContain(
      draft.applications[0]?.site,
    );
    const lesions = detail?.assessments.find(
      (a) => (a.payload as { instrument?: string }).instrument === "lesoes",
    );
    expect(lesions?.payload).toMatchObject({
      mucositisGrade: 4,
      description: "Úlcera em mucosa jugal D",
    });

    // The retracted op is still in the log.
    expect(
      fresh.record
        .select(patientAudit("p1"))
        .get()
        .find((e) => e.opId === secondSessionOp.id)?.retracted,
    ).toBe(true);
    expect(fresh.replication.export({}).some((op) => op.id === secondSessionOp.id)).toBe(true);
  });

  // The only test that binds a real socket — MAX_BODY_BYTES lives in
  // readBody, which handle() called directly never reaches.
  it("a real 500-operation publish batch passes under the body cap", async () => {
    const server = boot({ ONCOLIGHT_DB_PATH: ":memory:" });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      const registered = await fetch(`${baseUrl}/replicas`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ replicaId: "workspace-device" }),
      });
      const { token } = (await registered.json()) as { token: string };

      const BATCH = 500;
      const tk = await testKeys();
      const source = await replicaEngine("aparelho-1", tk);

      let perPatient = 0;
      let patients = 0;
      while (perPatient === 0 || source.replication.export({}).length + perPatient <= BATCH) {
        const before = source.replication.export({}).length;
        const id = `p${patients++}`;
        await source.record.commit(createPatient(id, richPatientFields(patients)));
        await source.record.commit(changeStatus(id, "in_treatment"));
        await source.record.commit(recordSession(id, fullSessionDraft()));
        perPatient = source.replication.export({}).length - before;
      }
      let note = 0;
      while (source.replication.export({}).length < BATCH) {
        await source.record.commit(updatePatient("p0", { notes: `Evolução ${note++}` }));
      }

      const batch = source.replication.export({});
      expect(batch).toHaveLength(BATCH);

      const crypto = cryptoFor(tk.keys);
      const wireBytes = Buffer.byteLength(
        JSON.stringify(
          await Promise.all(
            batch.map(async (op) => ({ opId: op.id, payload: await crypto.seal(op) })),
          ),
        ),
        "utf8",
      );

      const exSource = createExchange({
        replication: source.replication,
        cursors: memoryCursors(),
        token,
        baseUrl,
        ...crypto,
      });
      const published = await exSource.publish();
      expect(published.published).toBe(BATCH);

      const pull = await fetch(`${baseUrl}/log?since=0`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(pull.status).toBe(200);
      expect((await pull.json()) as readonly unknown[]).toHaveLength(BATCH);

      expect(wireBytes * 10).toBeLessThan(MAX_BODY_BYTES);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 60_000);
});

describe("erasing one patient through the real mediador", () => {
  it("erases a patient everywhere, key included, and refuses the operations back", async () => {
    const db = openDb(":memory:");
    const fetchImpl = directFetch(db);
    const token = await registerReplica(db, "workspace-device");

    const tk = await testKeys();
    const a = await replicaEngine("a", tk);
    const b = await replicaEngine("b", tk);
    const exA = exchangeFor(a, token, fetchImpl, tk.keys);
    const exB = exchangeFor(b, token, fetchImpl, tk.keys);

    await a.record.commit(createPatient("p1", { name: "Paciente Um", diagnosis: "LLA" }));
    await a.record.commit(createPatient("p2", { name: "Paciente Dois", diagnosis: "LMA" }));
    await exA.publish();
    await exB.requestSince();
    expect(b.record.select(patientList).get()).toHaveLength(2);

    // Everything in p1's scope, which is where distributeKey put the content key.
    const p1Ops = a.replication.export({}).filter((op) => op.scope === "p1");
    expect(p1Ops.some((op) => op.entity.kind === "patientKey")).toBe(true);
    const p1OpIds = p1Ops.map((op) => op.id);

    // The erasure record itself is in the workspace scope, so it outlives p1.
    await a.record.commit([
      {
        type: "event",
        entity: { kind: "erasure", id: "p1" },
        scope: WORKSPACE,
        payload: { reason: "Cadastro criado por engano." },
      },
    ]);
    const rowsBefore = db.since(0, 10_000).length;
    const erased = await exA.erase(p1OpIds);
    expect(erased).toMatchObject({ erased: p1OpIds.length });
    // The rows are gone from the mediador itself, not merely marked.
    expect(db.since(0, 10_000)).toHaveLength(rowsBefore - p1OpIds.length);
    await a.replication.remove(p1OpIds);
    // The record reaches the others the ordinary way, on the next sync cycle.
    await exA.publish();

    // B still holds p1 until it syncs; the tombstone list is what tells it.
    expect(b.record.select(patientList).get()).toHaveLength(2);
    const pulled = await exB.requestSince();
    expect(pulled.erased).toBe(p1OpIds.length);

    expect(b.record.select(patientList).get()).toHaveLength(1);
    expect(b.record.select(patientProfile("p1")).get()).toBeUndefined();
    expect(b.record.select(patientProfile("p2")).get()?.name).toBe("Paciente Dois");
    // The wrapped content key went with the scope, because it lived in it.
    expect(b.replication.export({}).some((op) => op.scope === "p1")).toBe(false);

    // The erasure itself survived, and names who did it and why.
    const record = b.replication.export({}).find((op) => op.entity.kind === "erasure");
    if (record?.type !== "event") throw new Error("expected the erasure record on b");
    expect(record.scope).toBe(WORKSPACE);
    expect(record.payload).toEqual({ reason: "Cadastro criado por engano." });

    // A replica that kept a copy and pushes it again gets nowhere.
    const stubborn = await handle(
      new Request(`${BASE}/log`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(
          await Promise.all(
            p1Ops.map(async (op) => ({ opId: op.id, payload: await cryptoFor(tk.keys).seal(op) })),
          ),
        ),
      }),
      db,
      blobs,
    );
    expect(await stubborn.json()).toEqual({ accepted: 0 });

    // And a fresh replica never learns p1 existed at all.
    const c = await replicaEngine("c", tk);
    const exC = exchangeFor(c, token, fetchImpl, tk.keys);
    await exC.requestSince();
    expect(c.record.select(patientList).get()).toHaveLength(1);
    expect(c.record.select(patientProfile("p1")).get()).toBeUndefined();
  });
});
