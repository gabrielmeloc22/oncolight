/** Oral Assessment Guide: eight categories, score 1-3 each, total 8-24, never 0. */
export const OAG_CATEGORIES = [
  {
    key: "fala",
    label: "Fala",
    scores: ["Normal", "Profunda ou rouca", "Dor ou dificuldade para falar"],
  },
  {
    key: "degluticao",
    label: "Deglutição",
    scores: ["Normal", "Alguma dor ao engolir", "Incapaz de engolir"],
  },
  {
    key: "labios",
    label: "Lábios",
    scores: ["Liso e úmido", "Seco ou rachado", "Ulcerado e sangrando"],
  },
  {
    key: "lingua",
    label: "Língua",
    scores: [
      "Rosa, úmida, papilas presentes",
      "Revestida ou com perda de papilas, aspecto brilhante",
      "Com bolhas, ulcerações ou rachada",
    ],
  },
  {
    key: "saliva",
    label: "Saliva",
    scores: ["Fluida", "Espessa ou pegajosa", "Ausente"],
  },
  {
    key: "mucosaJugal",
    label: "Mucosa jugal e palato",
    scores: [
      "Rosa e úmida",
      "Vermelhidão ou revestida, sem ulceração",
      "Ulceração com ou sem sangramento",
    ],
  },
  {
    key: "mucosaLabial",
    label: "Mucosa labial",
    scores: [
      "Rosa e úmida",
      "Vermelhidão ou revestida, sem ulceração",
      "Ulceração com ou sem sangramento",
    ],
  },
  {
    key: "gengiva",
    label: "Gengiva",
    scores: [
      "Rosa, pontilhada e firme",
      "Edematosa com ou sem vermelhidão",
      "Sangramento espontâneo ou à pressão",
    ],
  },
] as const;

export const CHIMES_QUESTIONS = [
  { key: "dorBoca", label: "Quanto de dor você sente hoje na boca ou garganta?" },
  {
    key: "engolirSaliva",
    label: "Quão difícil está engolir saliva hoje por causa da dor?",
  },
  { key: "comer", label: "Quão difícil está comer hoje por causa da dor?" },
  { key: "beber", label: "Quão difícil está beber hoje por causa da dor?" },
] as const;

export const CHIMES_FACES = [
  { value: 0, emoji: "😀", label: "Sem dor" },
  { value: 1, emoji: "🙂", label: "Dor suave" },
  { value: 2, emoji: "😐", label: "Dor moderada" },
  { value: 3, emoji: "😟", label: "Dor forte" },
  { value: 4, emoji: "😣", label: "Dor muito forte" },
  { value: 5, emoji: "😭", label: "Dor máxima" },
] as const;

/** WHO oral mucositis scale, 0 to 4. */
export const MUCOSITIS_GRADES = [
  { grade: 0, label: "Grau 0 — Sem alterações" },
  { grade: 1, label: "Grau 1 — Eritema, irritação, dor" },
  { grade: 2, label: "Grau 2 — Úlceras, dieta sólida" },
  { grade: 3, label: "Grau 3 — Úlceras, dieta líquida" },
  { grade: 4, label: "Grau 4 — Impossibilidade de alimentação" },
] as const;

export const FUNDAMENTAL_LESIONS = [
  "Mácula",
  "Úlcera",
  "Nódulo",
  "Placa",
  "Crosta",
  "Tumor",
  "Erosão",
  "Bolhas (vesículas)",
] as const;

export const LASER_SITES = [
  "Lábios (vermelhão)",
  "Lábios (mucosa)",
  "Mucosa jugal D",
  "Mucosa jugal E",
  "Palato duro",
  "Palato mole",
  "Ventre de língua",
  "Dorso de língua",
  "Borda de língua",
  "Assoalho de língua",
  "Ponta de língua",
] as const;

export const HEMATOLOGY_ANALYTES = [
  { key: "hematocrito", label: "Hematócrito (%)" },
  { key: "hemacias", label: "Hemácias (milhões/mm³)" },
  { key: "hemoglobina", label: "Hemoglobina (g/dL)" },
  { key: "leucocitos", label: "Leucócitos totais (/mm³)" },
  { key: "linfocitos", label: "Linfócitos (/mm³)" },
  { key: "plaquetas", label: "Plaquetas (/mm³)" },
  { key: "ureia", label: "Ureia (mg/dL)" },
  { key: "ast", label: "AST/TGO (U/L)" },
  { key: "alt", label: "ALT/TGP (U/L)" },
  { key: "dhl", label: "DHL" },
] as const;

export const GENERAL_SIGNS = [
  { key: "pele", label: "Expressão da pele" },
  { key: "apetite", label: "Apetite / alimentação" },
  { key: "disposicao", label: "Disposição para brincar" },
] as const;
