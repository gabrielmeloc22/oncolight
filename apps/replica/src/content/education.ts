// Eight of nine topics carry no sections — left empty rather than inventing plausible clinical guidance, pending nursing review.
// The ninth, mucosite-oral, is adapted from unreviewed AI-generated content; unreviewed: true makes the Article screen show that.

export type EducationSection = {
  readonly heading: string;
  readonly paragraphs: readonly string[];
};

export type EducationTopic = {
  readonly slug: string;
  readonly title: string;
  readonly description: string;
  readonly sections: readonly EducationSection[];
  /** True only for a topic with real, unreviewed content — never true for an empty topic. */
  readonly unreviewed?: boolean;
};

export const educationTopics: readonly EducationTopic[] = [
  {
    slug: "mucosite-oral",
    title: "Mucosite oral",
    description: "O que é, sinais e sintomas, fisiopatologia e classificação.",
    unreviewed: true,
    sections: [
      {
        heading: "O que é",
        paragraphs: [
          "A mucosite oral é uma toxicidade inflamatória da mucosa, frequentemente associada à quimioterapia, radioterapia e ao transplante de células-tronco hematopoiéticas. Trata-se de uma complicação comum no tratamento oncológico, especialmente em pacientes com câncer de cabeça e pescoço.",
          "A ocorrência e a gravidade da mucosite dependem de fatores relacionados ao tratamento, como tipo e dose da quimioterapia ou radioterapia, e também de fatores individuais, como idade, condição clínica e higiene oral. Em pacientes pediátricos, observa-se maior risco e gravidade, devido à alta taxa de renovação celular da mucosa oral.",
        ],
      },
      {
        heading: "Sinais e sintomas",
        paragraphs: [
          "Clinicamente, caracteriza-se por eritema, edema, ulcerações e dor, podendo evoluir para sangramento e infecções secundárias. Esses sinais e sintomas podem comprometer funções essenciais, como alimentação e fala, além de impactar diretamente a continuidade do tratamento oncológico.",
          "Devido ao seu impacto clínico significativo, a mucosite pode causar dor intensa, risco de infecções e até interrupção do tratamento oncológico, reforçando a importância de estratégias eficazes de prevenção e manejo.",
        ],
      },
      {
        heading: "Fisiopatologia",
        paragraphs: [
          "Sua fisiopatologia é multifatorial e envolve dano ao DNA das células epiteliais, produção de espécies reativas de oxigênio e liberação de citocinas pró-inflamatórias, como TNF-α, IL-1 e IL-6. Esse processo evolui de forma progressiva, passando por fases de iniciação, amplificação inflamatória, ulceração e cicatrização.",
        ],
      },
      {
        heading: "Classificação",
        paragraphs: [
          "A avaliação clínica é realizada, principalmente, por meio da escala da Organização Mundial da Saúde (OMS), que classifica a mucosite de grau 0 a grau 4, conforme a intensidade dos sinais e o impacto na alimentação.",
        ],
      },
    ],
  },
  {
    slug: "fotobiomodulacao",
    title: "Fotobiomodulação",
    description: "Definição, mecanismo de ação, fotossensibilizador e segurança.",
    sections: [],
  },
  {
    slug: "tecnicas-de-distracao",
    title: "Importância das técnicas de distração",
    description: "Estratégias não farmacológicas em pediatria.",
    sections: [],
  },
  {
    slug: "protocolos-clinicos",
    title: "Protocolos clínicos",
    description: "Documentos padronizados em PDF.",
    sections: [],
  },
  {
    slug: "boas-praticas-laser",
    title: "Boas práticas na aplicação do laser",
    description: "Checklist de segurança e biossegurança.",
    sections: [],
  },
  {
    slug: "casos-clinicos",
    title: "Casos clínicos ilustrativos",
    description: "Linha do tempo fotográfica por caso.",
    sections: [],
  },
  {
    slug: "videos-e-tutoriais",
    title: "Vídeos e tutoriais curtos",
    description: "Conteúdo audiovisual de apoio.",
    sections: [],
  },
  {
    slug: "referencias-cientificas",
    title: "Referências científicas e links úteis",
    description: "Artigos, diretrizes e recursos.",
    sections: [],
  },
  {
    slug: "noticias-e-atualizacoes",
    title: "Notícias e atualizações científicas",
    description: "Novidades da literatura.",
    sections: [],
  },
];
