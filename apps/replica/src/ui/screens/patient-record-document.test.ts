import { createEngine, memoryStore } from "@multi-class-crdt/engine";
import {
  blankApplication,
  blankSessionDraft,
  createPatient,
  type PatientProfile,
  patientProfile,
  recordSession,
  schemaOncoLight,
  sessionDetail,
  sessionList,
  UNANSWERED,
} from "@multi-class-crdt/schema-oncolight";
import { describe, expect, it } from "vitest";
import {
  type PatientRecordDocument,
  patientRecordDocument,
  type RecordBlock,
  type RecordedSession,
  type RecordField,
} from "./patient-record-document.js";

type Engine = Awaited<ReturnType<typeof createEngine>>;

async function engineWith(fields: Record<string, string>): Promise<Engine> {
  const e = await createEngine({
    store: memoryStore(),
    schema: schemaOncoLight,
    actor: "ana" as never,
    replica: "a" as never,
  });
  await e.record.commit(createPatient("p1", fields));
  return e;
}

async function sessionOn(e: Engine, date: string, site?: string): Promise<void> {
  const base = blankSessionDraft();
  await e.record.commit(
    recordSession("p1", {
      ...base,
      header: { ...base.header, date },
      applications: site
        ? ([{ ...blankApplication(site), points: 4 }] as typeof base.applications)
        : base.applications,
    }),
  );
}

function profileOf(e: Engine): PatientProfile {
  const patient = e.record.select(patientProfile("p1")).get();
  if (!patient) throw new Error("expected the patient to exist");
  return patient;
}

function recordedSessions(e: Engine): readonly RecordedSession[] {
  return e.record
    .select(sessionList("p1"))
    .get()
    .map((s) => {
      const detail = e.record.select(sessionDetail(s.id)).get();
      if (!detail) throw new Error(`expected a detail for session ${s.id}`);
      return { date: s.date, detail };
    });
}

/** The document as the screen and the PDF both receive it, built from the log. */
function documentOf(e: Engine, issuedAt = new Date(2026, 10, 15)): PatientRecordDocument {
  return patientRecordDocument(profileOf(e), recordedSessions(e), issuedAt);
}

function headings(blocks: readonly RecordBlock[]): readonly string[] {
  return blocks.flatMap((b) => [
    ...(b.heading === undefined ? [] : [b.heading]),
    ...headings(b.blocks),
  ]);
}

function fieldsIn(blocks: readonly RecordBlock[]): readonly RecordField[] {
  return blocks.flatMap((b) => [...b.fields, ...fieldsIn(b.blocks)]);
}

function fieldValue(doc: PatientRecordDocument, label: string): string | undefined {
  return fieldsIn(doc.blocks).find(([l]) => l === label)?.[1];
}

describe("patientRecordDocument", () => {
  it("reads forward in time, whatever order it is handed the sessions in", async () => {
    const e = await engineWith({ name: "Ana Beatriz" });
    await sessionOn(e, "2026-10-22");
    await sessionOn(e, "2026-10-01");
    await sessionOn(e, "2026-10-15");

    // The order a document reads in belongs to the document, so it is handed the
    // opposite of what `sessionList` gives and has to put it back.
    const doc = patientRecordDocument(
      profileOf(e),
      [...recordedSessions(e)].reverse(),
      new Date(2026, 10, 15),
    );
    const sessions = headings(doc.blocks).filter((h) => h.startsWith("Sessão de"));

    expect(sessions).toEqual([
      "Sessão de 01/10/2026",
      "Sessão de 15/10/2026",
      "Sessão de 22/10/2026",
    ]);
  });

  it("counts the sessions it carries, so a short document is visibly short", async () => {
    const e = await engineWith({ name: "Ana Beatriz" });
    await sessionOn(e, "2026-10-01");
    await sessionOn(e, "2026-10-08");

    expect(headings(documentOf(e).blocks)).toContain("Sessões de laserterapia (2)");
  });

  it("says in words that no session was recorded, rather than ending on a heading", async () => {
    const e = await engineWith({ name: "Ana Beatriz" });

    const sessions = documentOf(e).blocks.at(-1);

    expect(sessions?.heading).toBe("Sessões de laserterapia (0)");
    expect(sessions?.note).toBe("Nenhuma sessão registrada.");
  });

  it("writes a date the way a Brazilian document reads it, not as stored", async () => {
    const e = await engineWith({ name: "Ana Beatriz", birthDate: "2015-04-02" });

    expect(fieldValue(documentOf(e), "Data de nascimento")).toBe("02/04/2015");
  });

  it("stamps the day it was issued without asking the host for a locale", async () => {
    const e = await engineWith({ name: "Ana Beatriz" });

    // A single-digit day and month: a Brazilian document pads both.
    expect(documentOf(e, new Date(2026, 2, 5)).issuedOn).toBe("Emitido em 05/03/2026");
  });

  it("leaves out a field nobody filled, so the export is not a page of empty labels", async () => {
    const e = await engineWith({ name: "Ana Beatriz", diagnosis: "LLA" });

    const labels = fieldsIn(documentOf(e).blocks).map(([label]) => label);

    expect(labels).toContain("Diagnóstico");
    expect(labels).not.toContain("Município de residência");
  });

  it("never repeats the session's date as a field under its own heading", async () => {
    const e = await engineWith({ name: "Ana Beatriz" });
    await sessionOn(e, "2026-10-01");

    expect(headings(documentOf(e).blocks)).toContain("Sessão de 01/10/2026");
    expect(fieldsIn(documentOf(e).blocks).map(([label]) => label)).not.toContain("Data");
  });

  it("drops a heading with nothing under it", async () => {
    const e = await engineWith({ name: "Ana Beatriz" });
    const base = blankSessionDraft();
    // A session written before the header carried an indication or an acceptability.
    // The log keeps what it was given, so the document has to cope with the gap.
    await e.record.commit(
      recordSession("p1", {
        ...base,
        header: {
          ...base.header,
          date: "2026-10-01",
          indication: UNANSWERED as never,
          acceptability: UNANSWERED as never,
        },
      }),
    );

    // Its only remaining field was the date, which the session heading carries.
    expect(headings(documentOf(e).blocks)).not.toContain("Sessão");
    expect(headings(documentOf(e).blocks)).toContain("Sessão de 01/10/2026");
  });

  it("keeps each application under its own site, where a nurse looks for it", async () => {
    const e = await engineWith({ name: "Ana Beatriz" });
    await sessionOn(e, "2026-10-01", "Bochecha D");

    const applications = documentOf(e)
      .blocks.flatMap((b) => b.blocks)
      .flatMap((b) => b.blocks)
      .find((b) => b.heading === "Aplicações de laser (1)");

    expect(applications?.blocks.map((b) => b.heading)).toEqual(["Bochecha D"]);
    expect(applications?.blocks[0]?.fields).toContainEqual(["Número de pontos", "4"]);
  });

  it("names the file after the patient and the record number, both of which identify it", async () => {
    const e = await engineWith({ name: "Ana Beatriz", recordNumber: "0001" });

    const doc = documentOf(e);

    expect(doc.fileName).toBe("Prontuário - Ana Beatriz - 0001.pdf");
    expect(doc.subtitle).toBe("Ana Beatriz · Prontuário 0001");
  });

  it("still names the file when the team has not recorded a record number", async () => {
    const e = await engineWith({ name: "Ana Beatriz" });

    const doc = documentOf(e);

    expect(doc.fileName).toBe("Prontuário - Ana Beatriz.pdf");
    expect(doc.subtitle).toBe("Ana Beatriz");
  });

  it("keeps a name with a slash in it from reading as a path", async () => {
    const e = await engineWith({ name: "Ana/Beatriz" });

    expect(documentOf(e).fileName).toBe("Prontuário - Ana-Beatriz.pdf");
  });
});
