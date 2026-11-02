// Content comes from the nursing team's own document, transcribed unchanged.
// The four topics that carry no sections are left empty rather than inventing
// plausible clinical guidance; mucosite-oral keeps `unreviewed: true` until the
// team confirms the text there is theirs rather than the earlier draft.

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
    sections: [
      {
        heading: "Definição",
        paragraphs: [
          "A fotobiomodulação é uma terapia não invasiva que utiliza luz de baixa intensidade, nos espectros vermelho e infravermelho, para estimular respostas biológicas nos tecidos, sendo amplamente utilizada na prevenção e tratamento da mucosite oral.",
        ],
      },
      {
        heading: "Mecanismo de ação",
        paragraphs: [
          "A fotobiomodulação atua por meio da absorção da luz por fotorreceptores celulares, promovendo aumento da produção de ATP, estímulo à proliferação celular, síntese de colágeno e modulação da resposta inflamatória, favorecendo o reparo tecidual.",
        ],
      },
      {
        heading: "Uso de fotossensibilizador",
        paragraphs: [
          "Quando associada a um fotossensibilizador (terapia fotodinâmica), a luz promove a formação de espécies reativas de oxigênio com ação antimicrobiana, contribuindo para o controle de infecções locais e redução da dor.",
        ],
      },
      {
        heading: "Segurança da aplicação",
        paragraphs: [
          "Evidências científicas comprovam sua eficácia na prevenção e tratamento da mucosite oral, sendo recomendada pela MASCC/ISOO, e considerada segura e bem tolerada quando respeitados os parâmetros de aplicação e evitada a irradiação sobre áreas tumorais.",
        ],
      },
    ],
  },
  {
    slug: "tecnicas-de-distracao",
    title: "Importância das técnicas de distração",
    description: "Estratégias não farmacológicas em pediatria.",
    sections: [
      {
        heading: "Importância das técnicas de distração",
        paragraphs: [
          "Estratégias não farmacológicas, como técnicas de distração (música, vídeos e outros estímulos visuais/auditivos), são eficazes para reduzir dor, ansiedade e medo em pacientes pediátricos durante procedimentos, ao desviar a atenção do estímulo doloroso; além disso, melhoram a colaboração da criança, aumentam a aceitabilidade do procedimento, facilitam a execução pelo profissional e favorecem a continuidade do tratamento, devendo ser adaptadas à faixa etária, preferências e contexto clínico para um cuidado mais humanizado e eficaz.",
        ],
      },
    ],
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
    sections: [
      {
        heading: "Boas práticas na aplicação do laser",
        paragraphs: [
          "A aplicação da fotobiomodulação deve seguir rigorosos critérios de segurança, técnica e biossegurança para garantir eficácia e proteção, incluindo:",
          "o uso obrigatório de óculos de proteção por paciente e profissional;",
          "desinfecção da ponteira com álcool 70% e uso de barreiras (como plástico filme) para evitar contaminação;",
          "a técnica deve ser pontual, em contato e perpendicular ao tecido, com verificação da potência do equipamento antes e após cada sessão, além do respeito aos parâmetros de dose, tempo e comprimento de onda, evitando aplicação sobre áreas tumorais e realizando avaliação clínica prévia do paciente.",
        ],
      },
    ],
  },
  {
    // The clinical photographs that illustrate these cases are of identifiable
    // children and are deliberately not in this repository.
    slug: "casos-clinicos",
    title: "Casos clínicos ilustrativos",
    description: "Linha do tempo fotográfica por caso.",
    sections: [
      {
        heading: "Casos clínicos ilustrativos",
        paragraphs: [
          "Esta seção apresenta casos clínicos ilustrativos por meio de fotos da evolução clínica, permitindo visualizar, de forma sequencial, as mudanças na mucosa ao longo do tratamento com fotobiomodulação. As imagens evidenciam a redução da inflamação e a progressão da cicatrização, contribuindo para a compreensão prática da eficácia da terapia na rotina assistencial.",
        ],
      },
    ],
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
