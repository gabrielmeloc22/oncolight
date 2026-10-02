import type { AddressInfo } from "node:net";
import {
  amend,
  createEngine,
  type Engine,
  memoryStore,
  type Op,
  type OpId,
} from "@multi-class-crdt/engine";
import { type CursorStore, createExchange, type VersionVector } from "@multi-class-crdt/exchange";
import {
  amendSession,
  blankApplication,
  blankSessionDraft,
  changeStatus,
  createPatient,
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
import { type Db, openDb } from "./db.js";
import { handle } from "./handle.js";
import { boot, MAX_BODY_BYTES } from "./server.js";

/** Two real replicas exchange operations through a real mediador, calling
 * `handle()` directly. CRDT-replica identity ("a"/"b") and mediador-auth
 * identity are orthogonal: both replicas share one bearer token. */

const BASE = "https://mediador.local";

function directFetch(db: Db): typeof globalThis.fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    return handle(new Request(input, init), db);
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
  );
  const body = (await res.json()) as { token: string };
  return body.token;
}

// The real seal/open live in the replica; this test only needs the wire to carry the same bytes.
async function temporaryPlaintextSeal(op: Op): Promise<string> {
  return JSON.stringify(op);
}

async function temporaryPlaintextOpen(
  payload: string,
): Promise<Op | { readonly unreadable: true }> {
  try {
    return JSON.parse(payload) as Op;
  } catch {
    return { unreadable: true };
  }
}

function memoryCursors(): CursorStore {
  let state: { lastPublishedVV: VersionVector; lastMark: number } = {
    lastPublishedVV: {},
    lastMark: 0,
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

async function replicaEngine(replica: string): Promise<Engine> {
  return createEngine({
    store: memoryStore(),
    schema: schemaOncoLight,
    actor: "clinico" as never,
    replica: replica as never,
  });
}

function exchangeFor(engine: Engine, token: string, fetchImpl: typeof globalThis.fetch) {
  return createExchange({
    replication: engine.replication,
    cursors: memoryCursors(),
    token,
    baseUrl: BASE,
    seal: temporaryPlaintextSeal,
    open: temporaryPlaintextOpen,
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
    applications: base.applications.map((a) => ({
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

    const a = await replicaEngine("a");
    const b = await replicaEngine("b");
    const exA = exchangeFor(a, token, fetchImpl);
    const exB = exchangeFor(b, token, fetchImpl);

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

    const a = await replicaEngine("a");
    const b = await replicaEngine("b");
    const exA = exchangeFor(a, token, fetchImpl);
    const exB = exchangeFor(b, token, fetchImpl);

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

    const a = await replicaEngine("a");
    const b = await replicaEngine("b");
    const exA = exchangeFor(a, token, fetchImpl);

    // 501 patients, one attribute op each: strictly more than PULL_LIMIT.
    const BACKLOG = 501;
    const drafts = [];
    for (let i = 0; i < BACKLOG; i++) {
      drafts.push(...createPatient(`p${i}`, { name: `Paciente ${i}` }));
    }
    await a.record.commit(drafts);

    const published = await exA.publish();
    expect(published.published).toBe(BACKLOG);

    const onePage = await handle(
      new Request(`${BASE}/log?since=0`, { headers: { Authorization: `Bearer ${token}` } }),
      db,
    );
    const onePageRows = (await onePage.json()) as readonly unknown[];
    expect(onePageRows).toHaveLength(500);

    const fetchSpy = vi.fn(fetchImpl);
    const exB = exchangeFor(b, token, fetchSpy);

    const result = await exB.requestSince();

    expect(result.applied).toBe(BACKLOG);
    expect(result.duplicates).toBe(0);
    // Two data pages (500 + 1) plus the empty page that terminates the drain.
    expect(fetchSpy).toHaveBeenCalledTimes(3);

    expect(b.record.select(patientList).get()).toHaveLength(BACKLOG);
    expect(b.record.select(patientList).get()).toEqual(a.record.select(patientList).get());
  });

  /** Round-trips every operation through the opaque SQLite BLOB — accented text is what would
   * break first. Exercises every operation type the schema logs, including amendments and
   * retractions. */
  it("a fresh replica rebuilds every projection from the mediador's log alone", async () => {
    const db = openDb(":memory:");
    const fetchImpl = directFetch(db);
    const token = await registerReplica(db, "workspace-device");

    const source = await replicaEngine("aparelho-1");
    const exSource = exchangeFor(source, token, fetchImpl);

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
      applications: base.applications.map((a, i) =>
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
    const fresh = await replicaEngine("aparelho-2");
    const exFresh = exchangeFor(fresh, token, fetchImpl);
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
    const server = boot({ ONCOLIGHT_INSECURE_DEV: "1", ONCOLIGHT_DB_PATH: ":memory:" });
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
      const source = await replicaEngine("aparelho-1");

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

      const wireBytes = Buffer.byteLength(
        JSON.stringify(batch.map((op) => ({ opId: op.id, payload: JSON.stringify(op) }))),
        "utf8",
      );

      const exSource = createExchange({
        replication: source.replication,
        cursors: memoryCursors(),
        token,
        baseUrl,
        seal: temporaryPlaintextSeal,
        open: temporaryPlaintextOpen,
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
