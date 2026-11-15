import type { GENERAL_SIGNS } from "./instruments.js";

export const UNANSWERED = null;
export type Answered<T> = T | typeof UNANSWERED;

export type SessionPayload = {
  readonly date: string; // ISO
  readonly practitioner: string;
  readonly complaint: string;
  readonly indication: "tratamento" | "profilaxia";
  readonly acceptability: "otima" | "boa" | "regular" | "dificil";
  readonly oralHygiene: string;
  readonly notes: string;
};

export type OagPayload = {
  readonly instrument: "oag";
  /** category key to score, or UNANSWERED */
  readonly scores: Readonly<Record<string, Answered<1 | 2 | 3>>>;
  readonly notes: string;
};

export type ChimesPayload = {
  readonly instrument: "chimes";
  readonly answers: Readonly<Record<string, Answered<number>>>;
  readonly tookMedication: Answered<boolean>;
  readonly medicationForMouthPain: Answered<boolean>;
  readonly adultSeesSore: Answered<"sim" | "nao" | "nao_sei">;
};

export type LesionsPayload = {
  readonly instrument: "lesoes";
  readonly fundamental: readonly string[];
  readonly other: string;
  readonly mucositisGrade: Answered<0 | 1 | 2 | 3 | 4>;
  readonly description: string;
};

/** Keys mirror `GENERAL_SIGNS`. */
export type GeneralSignKey = (typeof GENERAL_SIGNS)[number]["key"];

export type GeneralSignsPayload = {
  readonly instrument: "sinais_gerais";
  /** One entry per `GeneralSignKey`; closed record. */
  readonly signs: Readonly<
    Record<GeneralSignKey, { state: Answered<"normal" | "alterado">; notes: string }>
  >;
};

export type AssessmentPayload = OagPayload | ChimesPayload | LesionsPayload | GeneralSignsPayload;

export type ApplicationPayload = {
  readonly site: string;
  readonly points: Answered<number>;
  readonly doseJoules: Answered<number>;
  readonly technique: Answered<"continuo" | "varredura">;
  readonly laser: Answered<"vermelho_660" | "infravermelho_808" | "apdt">;
  readonly targetLesion: string;
  readonly notes: string;
};

export type ExamPayload = {
  readonly baselineDate: string;
  readonly postChemoDate: string;
  /** analyte key to typed text (baseline/postChemo); not parsed as numbers */
  readonly values: Readonly<Record<string, { baseline: string; postChemo: string }>>;
};

export type PhotoPayload = {
  readonly moment: "antes" | "depois";
  readonly contentHash: string;
  /** Pixel dimensions. UNANSWERED (never 0) when not decoded. */
  readonly width: Answered<number>;
  readonly height: Answered<number>;
  readonly capturedAt: number;
};
