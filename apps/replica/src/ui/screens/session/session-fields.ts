import type { SessionPayload } from "@multi-class-crdt/schema-oncolight";

export type FieldDef = { readonly field: string; readonly label: string };

// The only source of Portuguese labels for the session header; Header.tsx and the
// divergence review both read this list, so their wording can never drift apart.
export const SESSION_HEADER_FIELDS: readonly FieldDef[] = [
  { field: "date", label: "Data" },
  { field: "practitioner", label: "Extensionista" },
  { field: "complaint", label: "Queixa principal" },
  { field: "indication", label: "Indicação da laserterapia" },
  { field: "acceptability", label: "Aceitabilidade" },
  { field: "oralHygiene", label: "Higiene oral" },
  { field: "notes", label: "Observações" },
];

const LABELS: Record<string, string> = Object.fromEntries(
  SESSION_HEADER_FIELDS.map(({ field, label }) => [field, label]),
);

// Falls back to the raw key rather than inventing a label Header.tsx doesn't have.
export function sessionFieldLabel(field: string): string {
  return LABELS[field] ?? field;
}

export const ACCEPTABILITY_LABELS: Record<SessionPayload["acceptability"], string> = {
  otima: "Ótima",
  boa: "Boa",
  regular: "Regular",
  dificil: "Difícil",
};

export const INDICATION_LABELS: Record<SessionPayload["indication"], string> = {
  tratamento: "Tratamento",
  profilaxia: "Profilaxia",
};
