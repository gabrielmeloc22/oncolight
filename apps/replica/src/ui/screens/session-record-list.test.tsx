import { createEngine, memoryStore } from "@multi-class-crdt/engine";
import {
  blankApplication,
  blankSessionDraft,
  createPatient,
  recordSession,
  schemaOncoLight,
  sessionDetail,
} from "@multi-class-crdt/schema-oncolight";
import { describe, expect, it } from "vitest";
import { groupSessionRecord } from "./session-record-list.js";

function blankApplicationFor() {
  return blankApplication("Palato duro");
}

async function sessionOf(
  mutate: (d: ReturnType<typeof blankSessionDraft>) => ReturnType<typeof blankSessionDraft>,
) {
  const e = await createEngine({
    schema: schemaOncoLight,
    store: memoryStore(),
    replica: "r1" as never,
    actor: "a1" as never,
  });
  await e.record.commit(createPatient("p1", { name: "Ana" }));
  await e.record.commit(recordSession("p1", mutate(blankSessionDraft())));
  const id = e.replication.export({}).find((o) => o.entity.kind === "session")?.entity.id;
  if (!id) throw new Error("expected a session");
  const detail = e.record.select(sessionDetail(id)).get();
  if (!detail) throw new Error("expected the session to resolve");
  return detail;
}

describe("groupSessionRecord, reading each instrument", () => {
  it("names every instrument in Portuguese, never a raw key", async () => {
    const detail = await sessionOf((d) => ({
      ...d,
      header: { ...d.header, date: "2026-09-01" },
      lesions: { ...d.lesions, mucositisGrade: 2 as const },
      oag: { ...d.oag, scores: { ...d.oag.scores, fala: 1 as const } },
      chimes: { ...d.chimes, tookMedication: true },
      generalSigns: {
        ...d.generalSigns,
        signs: {
          ...d.generalSigns.signs,
          pele: { state: "alterado" as const, notes: "Pálida" },
        },
      },
    }));

    const titles =
      groupSessionRecord(detail)
        .find((g) => g.heading.startsWith("Avaliações"))
        ?.items.map((i) => i.title) ?? [];

    expect(titles).not.toContain("sinais_gerais");
    expect(new Set(titles)).toEqual(
      new Set([
        "Descrição das lesões",
        "Guia de Avaliação Oral",
        "Escala de dor ChIMES",
        "Sinais gerais",
      ]),
    );
  });

  it("reads a nested instrument as values, never as [object Object]", async () => {
    const detail = await sessionOf((d) => ({
      ...d,
      header: { ...d.header, date: "2026-09-01" },
      generalSigns: {
        ...d.generalSigns,
        signs: {
          ...d.generalSigns.signs,
          pele: { state: "alterado" as const, notes: "Pálida" },
        },
      },
    }));

    const item = groupSessionRecord(detail)
      .find((g) => g.heading.startsWith("Avaliações"))
      ?.items.find((i) => i.title === "Sinais gerais");
    const values = item?.fields.map(([, value]) => value) ?? [];

    expect(values.some((v) => v.includes("[object"))).toBe(false);
    expect(values).toContain("Alterado");
    expect(values).toContain("Pálida");
  });

  it("turns a stored code into the wording the form used", async () => {
    const detail = await sessionOf((d) => ({
      ...d,
      header: { ...d.header, date: "2026-09-01" },
      oag: { ...d.oag, scores: { ...d.oag.scores, fala: 2 as const } },
    }));

    const item = groupSessionRecord(detail)
      .find((g) => g.heading.startsWith("Avaliações"))
      ?.items.find((i) => i.title === "Guia de Avaliação Oral");

    expect(item?.fields).toContainEqual(["Fala", "Profunda ou rouca"]);
  });
});

describe("groupSessionRecord, the session's own header", () => {
  it("does not repeat the date as both the row and its first field", async () => {
    const detail = await sessionOf((d) => ({
      ...d,
      header: { ...d.header, date: "2026-09-08", practitioner: "Marina" },
    }));

    const group = groupSessionRecord(detail).find((g) => g.heading === "Sessão");

    // One item, so the screen renders its fields directly and shows no row title.
    expect(group?.items).toHaveLength(1);
    expect(group?.items[0]?.title).not.toBe("2026-09-08");
    expect(group?.items[0]?.fields).toContainEqual(["Data", "08/09/2026"]);
  });
});

describe("groupSessionRecord", () => {
  it("counts repeated kinds in one heading instead of repeating a label", async () => {
    const detail = await sessionOf((d) => ({
      ...d,
      header: { ...d.header, date: "2026-09-01" },
      lesions: { ...d.lesions, mucositisGrade: 2 as const },
      oag: { ...d.oag, scores: { ...d.oag.scores, fala: 1 } },
    }));

    const groups = groupSessionRecord(detail);
    const headings = groups.map((g) => g.heading);

    expect(headings).toContain("Avaliações (2)");
    // One heading per kind: the old screen printed the same sentence per row.
    expect(new Set(headings).size).toBe(headings.length);
  });

  it("titles each laser application by its site, so two are told apart", async () => {
    const detail = await sessionOf((d) => ({
      ...d,
      header: { ...d.header, date: "2026-09-01" },
      applications: [
        { ...blankApplicationFor(), site: "Palato duro", points: 4, doseJoules: 2 },
        { ...blankApplicationFor(), site: "Bochecha D", points: 2, doseJoules: 1 },
      ] as typeof d.applications,
    }));

    const laser = groupSessionRecord(detail).find((g) => g.heading.startsWith("Aplicações"));
    // Order belongs to the projection; what matters is that each site is named.
    expect(new Set(laser?.items.map((i) => i.title))).toEqual(
      new Set(["Palato duro", "Bochecha D"]),
    );
  });

  it("shows a value that was filled and omits one that was not", async () => {
    const detail = await sessionOf((d) => ({
      ...d,
      header: { ...d.header, date: "2026-09-01" },
      applications: [
        { ...blankApplicationFor(), site: "Palato duro", points: 4, doseJoules: 2 },
      ] as typeof d.applications,
    }));

    const item = groupSessionRecord(detail).find((g) => g.heading.startsWith("Aplicações"))
      ?.items[0];
    const labels = item?.fields.map(([label]) => label) ?? [];

    expect(labels).toContain("Número de pontos");
    expect(labels).not.toContain("Observações");
  });

  it("names the aPDT protocol rather than leaving its raw key in the record", async () => {
    const detail = await sessionOf((d) => ({
      ...d,
      header: { ...d.header, date: "2026-09-01" },
      applications: [
        { ...blankApplicationFor(), site: "Palato duro", laser: "apdt" as const },
      ] as typeof d.applications,
    }));

    const item = groupSessionRecord(detail).find((g) => g.heading.startsWith("Aplicações"))
      ?.items[0];

    expect(item?.fields).toContainEqual(["Tipo de aplicação", "aPDT"]);
  });

  it("reads the exam's dates the way a record is read, not the way they are stored", async () => {
    const detail = await sessionOf((d) => ({
      ...d,
      header: { ...d.header, date: "2026-09-01" },
      hematology: { ...d.hematology, baselineDate: "2026-08-20", postChemoDate: "2026-09-03" },
    }));

    const exam = groupSessionRecord(detail).find((g) => g.heading === "Exame hematológico");

    expect(exam?.items[0]?.fields).toContainEqual(["Data da coleta (basal)", "20/08/2026"]);
    expect(exam?.items[0]?.fields).toContainEqual(["Data da coleta (pós-QT)", "03/09/2026"]);
  });

  it("carries the counts themselves, which are the reason the exam is in the record", async () => {
    const detail = await sessionOf((d) => ({
      ...d,
      header: { ...d.header, date: "2026-09-01" },
      hematology: {
        ...d.hematology,
        values: {
          ...d.hematology.values,
          hemoglobina: { baseline: "12,4", postChemo: "10,8" },
          plaquetas: { baseline: "", postChemo: "140000" },
        },
      },
    }));

    const fields = groupSessionRecord(detail).find((g) => g.heading === "Exame hematológico")
      ?.items[0]?.fields;

    expect(fields).toContainEqual(["Hemoglobina (g/dL) — basal", "12,4"]);
    expect(fields).toContainEqual(["Hemoglobina (g/dL) — pós-QT", "10,8"]);
    expect(fields).toContainEqual(["Plaquetas (/mm³) — pós-QT", "140000"]);
    // A cell nobody filled is absent, not a row of blanks between the ones that count.
    expect(fields?.map(([label]) => label)).not.toContain("Plaquetas (/mm³) — basal");
  });

  it("carries what the nurse wrote in the header, not only who saw the patient", async () => {
    const detail = await sessionOf((d) => ({
      ...d,
      header: {
        ...d.header,
        date: "2026-09-01",
        complaint: "Ardência leve ao mastigar.",
        indication: "profilaxia",
        acceptability: "regular",
        oralHygiene: "Bochecho com solução salina.",
        notes: "Retorno em uma semana.",
      },
    }));

    const fields = groupSessionRecord(detail).find((g) => g.heading === "Sessão")?.items[0]?.fields;

    expect(fields).toContainEqual(["Queixa principal", "Ardência leve ao mastigar."]);
    expect(fields).toContainEqual(["Indicação da laserterapia", "Profilaxia"]);
    expect(fields).toContainEqual(["Aceitabilidade", "Regular"]);
    expect(fields).toContainEqual(["Higiene oral", "Bochecho com solução salina."]);
    expect(fields).toContainEqual(["Observações", "Retorno em uma semana."]);
  });
});
