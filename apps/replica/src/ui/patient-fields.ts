export type FieldDef = { readonly field: string; readonly label: string; readonly type?: "date" };

// The only source of Portuguese field labels for `PATIENT_FIELDS`; PatientForm and the
// divergence review both read this list, so their wording can never drift apart.
export const PATIENT_FORM_FIELDS: readonly FieldDef[] = [
  { field: "name", label: "Nome do paciente" },
  { field: "recordNumber", label: "Prontuário" },
  { field: "birthDate", label: "Data de nascimento", type: "date" },
  { field: "treatmentStart", label: "Início do tratamento", type: "date" },
  { field: "diagnosis", label: "Diagnóstico" },
  { field: "region", label: "Região" },
  { field: "city", label: "Município de residência" },
  { field: "treatment", label: "Tratamento, droga e dose" },
  { field: "companion", label: "Acompanhante" },
  { field: "kinship", label: "Grau de parentesco" },
  { field: "contact", label: "Contato" },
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
