export type TeamMember = {
  readonly name: string;
  readonly role: string;
};

/** Shown on the team screen, in the order the project lists them. */
export const TEAM_INTRO = "Projeto interdisciplinar de pesquisa e cuidado em oncologia pediátrica.";

export const teamMembers: readonly TeamMember[] = [
  { name: "Yasmim Mirelly Cordeiro Nunes", role: "Pesquisadora" },
  { name: "Juliana Andréia de Souza Fernandes", role: "Dr.ª em Enfermagem e Pesquisadora" },
  { name: "José Gabriel de Melo Costa", role: "Desenvolvedor" },
  { name: "Tiago Lima Massoni", role: "Supervisor de desenvolvimento" },
];

/** The address shown for support, and the one the contact row opens. */
export const SUPPORT_EMAIL = "suporte@oncolight.br";

/** First letter of the first two names, which is what the avatar circle shows. */
export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/);
  const first = parts[0]?.charAt(0) ?? "";
  const second = parts.length > 1 ? (parts[1]?.charAt(0) ?? "") : "";
  return (first + second).toUpperCase();
}
