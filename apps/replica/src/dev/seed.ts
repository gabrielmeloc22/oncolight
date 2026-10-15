import type { Engine } from "@multi-class-crdt/engine";
import { newOpId } from "@multi-class-crdt/engine";
import {
  type ApplicationPayload,
  amendSession,
  blankApplication,
  blankSessionDraft,
  CHIMES_QUESTIONS,
  type ChimesPayload,
  changeStatus,
  createPatient,
  draftFromSession,
  type ExamPayload,
  FUNDAMENTAL_LESIONS,
  type GeneralSignKey,
  type GeneralSignsPayload,
  HEMATOLOGY_ANALYTES,
  LASER_SITES,
  type LesionsPayload,
  OAG_CATEGORIES,
  type OagPayload,
  type PatientFields,
  recordSession,
  type SessionDraft,
  type SessionPayload,
  type Status,
  sessionDetail,
} from "@multi-class-crdt/schema-oncolight";
import { localIsoDay } from "../local-day.js";

/** Every seeded patient's name carries this marker, so seeded data can never be mistaken for a real record. */
export const DEMO_MARKER = "Demonstração";

/** `n` days before `from`, as the ISO date string every clinical date field expects. */
function daysAgo(n: number, from: Date): string {
  const d = new Date(from);
  d.setDate(d.getDate() - n);
  return localIsoDay(d);
}

function header(date: string, overrides: Partial<SessionPayload> = {}): SessionPayload {
  return {
    date,
    practitioner: "Extensionista de odontologia",
    complaint: "",
    indication: "tratamento",
    acceptability: "boa",
    oralHygiene: "",
    notes: "",
    ...overrides,
  };
}

/** `scores[i]` fills `OAG_CATEGORIES[i]` — positional, reads as one clinical picture. */
function oag(scores: readonly (1 | 2 | 3)[], notes = ""): OagPayload {
  return {
    instrument: "oag",
    scores: Object.fromEntries(OAG_CATEGORIES.map((c, i) => [c.key, scores[i] ?? 1])),
    notes,
  };
}

/** `answers[i]` fills `CHIMES_QUESTIONS[i]` — same positional convention as `oag`. */
function chimes(
  answers: readonly number[],
  tookMedication: boolean,
  medicationForMouthPain: boolean,
  adultSeesSore: "sim" | "nao" | "nao_sei",
): ChimesPayload {
  return {
    instrument: "chimes",
    answers: Object.fromEntries(CHIMES_QUESTIONS.map((q, i) => [q.key, answers[i] ?? 0])),
    tookMedication,
    medicationForMouthPain,
    adultSeesSore,
  };
}

function lesions(
  fundamentalIndexes: readonly number[],
  mucositisGrade: 0 | 1 | 2 | 3 | 4,
  description: string,
  other = "",
): LesionsPayload {
  return {
    instrument: "lesoes",
    fundamental: fundamentalIndexes
      .map((i) => FUNDAMENTAL_LESIONS[i])
      .filter((v): v is (typeof FUNDAMENTAL_LESIONS)[number] => v !== undefined),
    other,
    mucositisGrade,
    description,
  };
}

function generalSigns(
  signs: Readonly<Record<GeneralSignKey, { state: "normal" | "alterado"; notes: string }>>,
): GeneralSignsPayload {
  return { instrument: "sinais_gerais", signs };
}

function hematology(
  baselineDate: string,
  postChemoDate: string,
  values: Readonly<Record<string, { baseline: string; postChemo: string }>>,
): ExamPayload {
  return {
    baselineDate,
    postChemoDate,
    values: Object.fromEntries(
      HEMATOLOGY_ANALYTES.map((a) => [a.key, values[a.key] ?? { baseline: "", postChemo: "" }]),
    ),
  };
}

function application(site: string, overrides: Partial<ApplicationPayload>): ApplicationPayload {
  return { ...blankApplication(site), ...overrides };
}

// Lays filled rows over the full site catalog; a site outside the catalog throws instead of being silently dropped.
function applications(fills: readonly ApplicationPayload[]): ApplicationPayload[] {
  for (const fill of fills) {
    if (!LASER_SITES.some((site) => site === fill.site)) {
      throw new Error(`seed: "${fill.site}" is not one of LASER_SITES`);
    }
  }
  return LASER_SITES.map((site) => fills.find((f) => f.site === site) ?? blankApplication(site));
}

type DemoSession = {
  readonly draft: SessionDraft;
  /** When present, the session is recorded then corrected through the real `amendSession` path. */
  readonly amend?: (edited: SessionDraft) => SessionDraft;
};

type DemoPatient = {
  readonly fields: PatientFields;
  readonly status?: Status;
  readonly sessions: readonly DemoSession[];
};

function demoPatients(now: Date): readonly DemoPatient[] {
  const blank = blankSessionDraft();

  return [
    {
      fields: {
        name: `Larissa Prado ${DEMO_MARKER}`,
        recordNumber: "DEMO-0001",
        diagnosis: "Leucemia linfoblástica aguda (LLA)",
        birthDate: "2017-04-22",
        treatmentStart: daysAgo(90, now),
        region: "Sudeste",
        city: "Campinas",
        sex: "feminino",
      },
      sessions: [
        {
          draft: {
            ...blank,
            header: header(daysAgo(9, now), {
              complaint: "Sem queixas relatadas hoje.",
              oralHygiene: "Higiene oral regular, escova macia.",
            }),
            applications: applications([
              application("Lábios (mucosa)", {
                points: 2,
                doseJoules: 4,
                technique: "continuo",
                laser: "vermelho_660",
              }),
              application("Mucosa jugal D", {
                points: 2,
                doseJoules: 4,
                technique: "varredura",
                laser: "infravermelho_808",
              }),
            ]),
          },
        },
        {
          draft: {
            ...blank,
            header: header(daysAgo(2, now), {
              complaint: "Ardência leve ao mastigar.",
              oralHygiene: "Bochecho com solução salina três vezes ao dia.",
              acceptability: "boa",
            }),
            oag: oag([1, 2, 1, 2, 1, 1, 1, 2], "Mucosa jugal levemente revestida."),
            chimes: chimes([1, 1, 2, 1], true, true, "sim"),
            lesions: lesions([1], 1, "Eritema leve em mucosa jugal direita.", ""),
            generalSigns: generalSigns({
              pele: { state: "normal", notes: "" },
              apetite: { state: "alterado", notes: "Redução leve pela mucosite." },
              disposicao: { state: "normal", notes: "" },
            }),
            applications: applications([
              application("Mucosa jugal D", {
                points: 2,
                doseJoules: 4,
                technique: "continuo",
                laser: "vermelho_660",
                targetLesion: "Eritema em mucosa jugal direita",
              }),
              application("Palato duro", {
                points: 1,
                doseJoules: 4,
                technique: "continuo",
                laser: "vermelho_660",
              }),
              application("Ventre de língua", {
                points: 1,
                doseJoules: 4,
                technique: "varredura",
                laser: "infravermelho_808",
              }),
            ]),
            hematology: hematology(daysAgo(3, now), daysAgo(1, now), {
              leucocitos: { baseline: "6200", postChemo: "3100" },
              hemoglobina: { baseline: "12,4", postChemo: "10,8" },
              plaquetas: { baseline: "230000", postChemo: "140000" },
            }),
          },
        },
      ],
    },
    {
      fields: {
        name: `Bento Carvalho ${DEMO_MARKER}`,
        recordNumber: "DEMO-0002",
        diagnosis: "Linfoma de Hodgkin",
        birthDate: "2014-11-05",
        treatmentStart: daysAgo(120, now),
        region: "Nordeste",
        city: "Recife",
        sex: "masculino",
      },
      sessions: [
        {
          draft: {
            ...blank,
            header: header(daysAgo(14, now), { complaint: "Sensibilidade ao frio." }),
            oag: oag([1, 1, 1, 1, 1, 2, 1, 1], ""),
            applications: applications([
              application("Palato duro", {
                points: 1,
                doseJoules: 4,
                technique: "continuo",
                laser: "vermelho_660",
              }),
              application("Palato mole", {
                points: 1,
                doseJoules: 4,
                technique: "continuo",
                laser: "vermelho_660",
              }),
            ]),
          },
        },
        {
          draft: {
            ...blank,
            header: header(daysAgo(5, now), {
              complaint: "Dor leve ao engolir.",
              oralHygiene: "Bochecho com solução salina três vezes ao dia.",
            }),
            chimes: chimes([1, 1, 2, 1], true, true, "sim"),
            generalSigns: generalSigns({
              pele: { state: "normal", notes: "" },
              apetite: { state: "alterado", notes: "Reduzido pela dor leve." },
              disposicao: { state: "normal", notes: "" },
            }),
            applications: applications([
              application("Palato duro", {
                points: 1,
                doseJoules: 4,
                technique: "continuo",
                laser: "vermelho_660",
              }),
              application("Palato mole", {
                points: 1,
                doseJoules: 4,
                technique: "continuo",
                laser: "vermelho_660",
              }),
            ]),
          },
          amend: (edited) => ({
            ...edited,
            header: {
              ...edited.header,
              complaint: "Dor moderada ao engolir, com piora após as refeições.",
            },
            chimes: { ...edited.chimes, answers: { ...edited.chimes.answers, dorBoca: 2 } },
            applications: edited.applications.map((a) =>
              a.site === "Palato mole" ? blankApplication("Palato mole") : a,
            ),
          }),
        },
      ],
    },
    {
      fields: {
        name: `Isadora Martins ${DEMO_MARKER}`,
        recordNumber: "DEMO-0003",
        diagnosis: "Osteossarcoma",
        birthDate: "2012-02-18",
        treatmentStart: daysAgo(200, now),
        region: "Sul",
        city: "Curitiba",
        sex: "feminino",
      },
      status: "completed",
      sessions: [
        {
          draft: {
            ...blank,
            header: header(daysAgo(40, now), { complaint: "Ferida na língua." }),
            lesions: lesions([1, 7], 2, "Úlcera em borda de língua, com dor à mastigação."),
            applications: applications([
              application("Borda de língua", {
                points: 1,
                doseJoules: 4,
                technique: "continuo",
                laser: "vermelho_660",
                targetLesion: "Úlcera em borda de língua",
              }),
            ]),
          },
        },
        {
          draft: {
            ...blank,
            header: header(daysAgo(30, now), { complaint: "Retorno para reavaliação." }),
            generalSigns: generalSigns({
              pele: { state: "alterado", notes: "Palidez leve." },
              apetite: { state: "normal", notes: "" },
              disposicao: { state: "alterado", notes: "Mais sonolenta que o habitual." },
            }),
            hematology: hematology(daysAgo(31, now), daysAgo(29, now), {
              hemoglobina: { baseline: "11,0", postChemo: "9,6" },
              leucocitos: { baseline: "5400", postChemo: "2600" },
            }),
          },
        },
        {
          draft: {
            ...blank,
            header: header(daysAgo(21, now), { complaint: "Sem queixas." }),
            applications: applications([
              application("Borda de língua", {
                points: 1,
                doseJoules: 4,
                technique: "continuo",
                laser: "vermelho_660",
              }),
              application("Assoalho de língua", {
                points: 1,
                doseJoules: 4,
                technique: "varredura",
                laser: "infravermelho_808",
              }),
            ]),
          },
        },
      ],
    },
    {
      fields: {
        name: `Théo Ferreira ${DEMO_MARKER}`,
        recordNumber: "DEMO-0004",
        diagnosis: "Neuroblastoma",
        birthDate: "2018-08-30",
        treatmentStart: daysAgo(45, now),
        region: "Centro-Oeste",
        city: "Goiânia",
        sex: "masculino",
      },
      sessions: [
        {
          draft: {
            ...blank,
            header: header(daysAgo(10, now), { complaint: "Boca seca." }),
            oag: oag([1, 1, 2, 1, 2, 1, 1, 1], ""),
            chimes: chimes([0, 1, 1, 0], false, false, "nao"),
            applications: applications([
              application("Dorso de língua", {
                points: 1,
                doseJoules: 4,
                technique: "continuo",
                laser: "vermelho_660",
              }),
            ]),
          },
        },
        {
          draft: {
            ...blank,
            header: header(daysAgo(4, now), { complaint: "Sensibilidade em mucosa jugal." }),
            lesions: lesions([], 0, ""),
            hematology: hematology(daysAgo(5, now), daysAgo(3, now), {
              plaquetas: { baseline: "210000", postChemo: "150000" },
            }),
            applications: applications([
              application("Mucosa jugal E", {
                points: 2,
                doseJoules: 4,
                technique: "continuo",
                laser: "vermelho_660",
              }),
            ]),
          },
        },
      ],
    },
  ];
}

// Goes through record.commit like the UI does. Photos are never seeded — a synthetic contentHash would point at no real bytes.
export async function seedDemoData(
  record: Engine["record"],
  now: Date = new Date(),
): Promise<void> {
  for (const patient of demoPatients(now)) {
    const id = newOpId() as string;
    await record.commit(createPatient(id, patient.fields));
    if (patient.status) await record.commit(changeStatus(id, patient.status));

    for (const session of patient.sessions) {
      const drafts = recordSession(id, session.draft);
      await record.commit(drafts);
      if (!session.amend) continue;

      // recordSession always pushes the session (header) event first.
      const [sessionDraft] = drafts;
      if (!sessionDraft) throw new Error("seed: recordSession emitted no operations");
      const sessionId = sessionDraft.entity.id;

      const recorded = record.select(sessionDetail(sessionId)).get();
      if (!recorded) throw new Error("seed: recorded session did not resolve in the projection");

      const edited = session.amend(draftFromSession(recorded));
      await record.commit(amendSession(sessionId, recorded, edited));
    }
  }
}
