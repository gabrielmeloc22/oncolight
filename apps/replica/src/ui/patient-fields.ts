export type FieldDef = {
  readonly field: string;
  readonly label: string;
  readonly type?: "date" | "number" | "textarea";
  /** A closed list. Absent means free text. */
  readonly options?: readonly string[];
  /** Groups the field under a heading on the form. */
  readonly section: string;
};

/**
 * The socioeconomic categories follow IBGE, so the cohort can be described in
 * the same terms as national data. Two are noted where IBGE does not map
 * cleanly onto a paediatric record.
 */
const SEX = ["Masculino", "Feminino"] as const;

const MARITAL_STATUS = [
  "Solteiro(a)",
  "Casado(a)",
  "União estável",
  "Separado(a) judicialmente",
  "Divorciado(a)",
  "Viúvo(a)",
] as const;

const RACE = ["Branca", "Preta", "Parda", "Amarela", "Indígena"] as const;

/** IBGE's nível de instrução. */
const EDUCATION = [
  "Sem instrução",
  "Fundamental incompleto",
  "Fundamental completo",
  "Médio incompleto",
  "Médio completo",
  "Superior incompleto",
  "Superior completo",
] as const;

/**
 * IBGE asks only whether the person attends school. A child in treatment
 * commonly attends irregularly, which is the distinction this record needs, so
 * the middle option is ours rather than IBGE's.
 */
const SCHOOL_ATTENDANCE = [
  "Frequenta regularmente",
  "Frequenta irregularmente",
  "Não frequenta",
] as const;

/** IBGE's household income bands, in minimum wages. */
const HOUSEHOLD_INCOME = [
  "Até 1 salário mínimo",
  "Mais de 1 a 2 salários mínimos",
  "Mais de 2 a 3 salários mínimos",
  "Mais de 3 a 5 salários mínimos",
  "Mais de 5 a 10 salários mínimos",
  "Mais de 10 salários mínimos",
  "Sem rendimento",
] as const;

// The only source of Portuguese field labels for `PATIENT_FIELDS`; PatientForm and the
// divergence review both read this list, so their wording can never drift apart.
export const PATIENT_FORM_FIELDS: readonly FieldDef[] = [
  { section: "Identificação", field: "name", label: "Nome do paciente" },
  { section: "Identificação", field: "recordNumber", label: "Prontuário" },
  { section: "Identificação", field: "birthDate", label: "Data de nascimento", type: "date" },
  {
    section: "Identificação",
    field: "treatmentStart",
    label: "Início do tratamento",
    type: "date",
  },
  { section: "Identificação", field: "diagnosis", label: "Diagnóstico" },
  { section: "Identificação", field: "region", label: "Região" },
  { section: "Identificação", field: "city", label: "Município de residência" },
  { section: "Identificação", field: "treatment", label: "Tratamento, droga e dose" },

  { section: "Dados socioeconômicos", field: "sex", label: "Sexo", options: SEX },
  {
    section: "Dados socioeconômicos",
    field: "maritalStatus",
    label: "Estado civil",
    options: MARITAL_STATUS,
  },
  { section: "Dados socioeconômicos", field: "race", label: "Cor ou raça", options: RACE },
  {
    section: "Dados socioeconômicos",
    field: "education",
    label: "Escolaridade",
    options: EDUCATION,
  },
  {
    section: "Dados socioeconômicos",
    field: "schoolAttendance",
    label: "Frequência escolar",
    options: SCHOOL_ATTENDANCE,
  },
  {
    section: "Dados socioeconômicos",
    field: "householdIncome",
    label: "Renda familiar",
    options: HOUSEHOLD_INCOME,
  },
  { section: "Dados socioeconômicos", field: "companion", label: "Acompanhante" },
  { section: "Dados socioeconômicos", field: "kinship", label: "Grau de parentesco" },
  { section: "Dados socioeconômicos", field: "contact", label: "Contato" },

  { section: "Índice CPOD / ceo-d", field: "cpodC", label: "C — cariados", type: "number" },
  { section: "Índice CPOD / ceo-d", field: "cpodP", label: "P — perdidos", type: "number" },
  { section: "Índice CPOD / ceo-d", field: "cpodO", label: "O — obturados", type: "number" },

  {
    section: "Observações importantes",
    field: "notes",
    label: "Problemas sistêmicos e outras observações",
    type: "textarea",
  },
];

/** Form order, grouped, so the screen can render one heading per section. */
export const PATIENT_FORM_SECTIONS: readonly string[] = [
  ...new Set(PATIENT_FORM_FIELDS.map(({ section }) => section)),
];

const LABELS: Record<string, string> = Object.fromEntries(
  PATIENT_FORM_FIELDS.map(({ field, label }) => [field, label]),
);

// Falls back to the raw key rather than inventing a label PatientForm doesn't have.
export function patientFieldLabel(field: string): string {
  return LABELS[field] ?? field;
}

/** Form order, so several fields listed together read the way the form does. */
export function patientFieldOrder(field: string): number {
  const at = PATIENT_FORM_FIELDS.findIndex((f) => f.field === field);
  return at === -1 ? PATIENT_FORM_FIELDS.length : at;
}
