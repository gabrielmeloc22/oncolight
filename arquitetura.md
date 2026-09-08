# Protocolo de replicação clínica

**Especificação.** Documento de referência do projeto Onco Light e base da seção de arquitetura do artigo.

Versão 3 · 22/08/2026

---

## Descrição geral

O protocolo permite que várias réplicas de um registro clínico sejam editadas de forma independente, sem conectividade, e depois convirjam para um mesmo estado sem que nenhuma observação seja perdida em silêncio.

Cada aparelho é uma réplica completa. Toda escrita nasce local e é imediatamente durável. A troca de dados entre réplicas é assíncrona e opcional.

O protocolo se divide em **quatro componentes praticamente independentes**:

- **Registro clínico** — define o que uma operação significa: quais entidades existem, quais tipos de operação existem e a que classe cada campo pertence.
- **Replicação** — define como operações vindas de réplicas independentes se combinam em um único estado, e o que fazer quando não se combinam.
- **Envelope** — define como uma operação é selada antes de deixar a réplica e como sua integridade é verificada ao chegar.
- **Troca** — define como envelopes selados se movem entre réplicas.

A independência entre camadas é a propriedade central: trocar o mecanismo de troca não afeta o merge, mudar uma política de merge não afeta o selo, e acrescentar um tipo de entidade não afeta nenhuma camada abaixo da primeira.

```mermaid
flowchart TB
    subgraph RA["Réplica A"]
        direction TB
        A1["1 · Registro clínico"]
        A2["2 · Replicação"]
        A3["3 · Envelope"]
        A4["4 · Troca"]
        A1 <--> A2 <--> A3 <--> A4
    end

    M["Mediador<br/>guarda e encaminha<br/>opera somente na camada 4"]

    subgraph RB["Réplica B"]
        direction TB
        B1["1 · Registro clínico"]
        B2["2 · Replicação"]
        B3["3 · Envelope"]
        B4["4 · Troca"]
        B1 <--> B2 <--> B3 <--> B4
    end

    A4 <--> M
    M <--> B4
    A4 <-.troca direta.-> B4
```

---

## Papéis

**Réplica.** Guarda o registro completo, aceita escritas sem coordenação, resolve merge e apresenta o estado ao usuário. Todas as réplicas executam a mesma lógica; nenhuma é autoritativa.

**Mediador.** Guarda envelopes e os encaminha a réplicas que ainda não os receberam. Existe porque réplicas raramente estão disponíveis ao mesmo tempo — um registro feito num turno precisa alcançar quem trabalha no turno seguinte. O mediador é opcional: réplicas simultaneamente disponíveis podem trocar envelopes diretamente.

O mediador nunca funde, nunca decifra e nunca valida regra clínica. Não é autoridade sobre o estado.

---

## 1 · Registro clínico

**Define** o vocabulário do domínio.

**Entidades:** paciente, sessão de fotobiomodulação, avaliação clínica, exame laboratorial, terapia, foto de evolução.

**Tipos de operação:** criação de entidade, atualização de atributo, registro de evento, emenda, retratação, mudança de situação, fusão de entidades.

**Classe de campo.** Cada campo é declarado como pertencente a uma classe, e é a classe que determina a política de merge da camada 2:

| Classe | Exemplos |
|---|---|
| Evento imutável | sessão, avaliação, exame, foto |
| Atributo descritivo | nome, responsável, cidade, convênio |
| Máquina de estados | situação do paciente |
| Emenda | correção de uma sessão já registrada |
| Identidade de entidade | dois cadastros do mesmo paciente |

**Não conhece:** armazenamento, ordem de chegada, criptografia ou conectividade. É um vocabulário, não um mecanismo.

---

## 2 · Replicação

**Define** como um conjunto de operações vira estado, e o que acontece quando réplicas discordam.

**Log de operações.** Somente acréscimo. Nada é atualizado no lugar. Cada operação carrega dois identificadores distintos: **autor**, quem registrou, exigência de auditoria clínica; e **réplica de origem**, necessário à replicação. O mesmo profissional em dois aparelhos são duas réplicas e um só autor.

**Projeções.** O estado apresentado é sempre uma dobra sobre o log. Campo derivado nunca é armazenado. A dobra é uma função pura, o que permite executá-la de forma idêntica em uma réplica real e em simulação.

**Causalidade.** Vetores de versão indexados por réplica de origem estabelecem o que aconteceu antes do quê. Carimbos de tempo servem para exibição, nunca para ordenar: não existe relógio global.

**Políticas de merge**, uma por classe de campo:

| Classe | Política |
|---|---|
| Evento imutável | mantém os dois registros — conjunto de acréscimo |
| Atributo descritivo | último escrito vence, valor perdedor preservado no log |
| Máquina de estados | merge sobre o reticulado de estados |
| Emenda | ambas coexistem, a mais recente é apresentada |
| Identidade de entidade | escala para decisão humana |

**Garantias.** O merge é comutativo, associativo e idempotente: réplicas que receberam o mesmo conjunto de operações apresentam o mesmo estado, qualquer que tenha sido a ordem ou a repetição das entregas.

**Princípio.** Nenhum caminho descarta operação em silêncio. Ou funde, ou preserva as duas versões, ou escala para um humano — e a decisão humana é registrada como nova operação, replicando como qualquer outra.

**Não conhece:** como as operações chegaram, se vieram seladas, se houve conectividade.

---

## 3 · Envelope

**Define** quem pode ler uma operação.

**Hierarquia de chaves.** Uma chave de conteúdo por paciente, envelopada por uma chave de workspace. A chave de workspace é entregue a uma réplica uma única vez, em um ato de admissão fora de banda, e nunca é confiada ao mediador. O escopo por paciente é o que torna possível o apagamento de um paciente pela destruição da sua chave.

**Selo.** Cifra autenticada. A tag de autenticação dá verificação de integridade por operação: uma operação alterada em trânsito não abre. A réplica receptora verifica antes de aplicar.

**Estrutura do envelope.** Fora do selo fica apenas o mínimo necessário para que o mediador armazene e desduplique.

```mermaid
flowchart LR
    subgraph ENV["Envelope"]
        direction TB
        OUT["Fora do selo<br/>identificador opaco da operação"]
        IN["Dentro do selo<br/>tipo da operação · entidade · paciente<br/>conteúdo · autor · réplica de origem<br/>vetor de versão · carimbo de tempo"]
    end
    OUT --- IN
```

O identificador da operação é gerado aleatoriamente pela réplica e não deriva de nenhum dado do domínio. Deliberadamente não é um hash de identificador clínico: espaços de identificadores clínicos são pequenos o bastante para que um hash seja revertido por enumeração.

**Consequência.** O mediador guarda texto cifrado e não consegue ler conteúdo clínico — controle de segurança, não anonimização. Os dados seguem sendo dados pessoais.

**Não conhece:** o significado clínico do conteúdo, nem como o envelope viajará.

---

## 4 · Troca

**Define** como envelopes se movem entre réplicas.

Duas primitivas abstratas:

- **Publicar** — uma réplica oferece envelopes que produziu.
- **Solicitar desde uma marca** — uma réplica pede tudo o que apareceu depois de um ponto que já conhece.

A marca de progresso é uma ordem total atribuída por quem armazena, não um carimbo de tempo e não um identificador de réplica. Republicar um envelope já conhecido não tem efeito: a desduplicação usa o identificador opaco.

**Uma solicitação devolve tudo desde a marca.** O mecanismo de troca nunca precisa saber a que paciente uma operação se refere — e é por isso que manter esta camada ignorante é uma propriedade de privacidade, não apenas de simplicidade.

Qualquer mecanismo capaz de sustentar essas duas primitivas serve: requisição-resposta sobre a rede, chamada remota, canal ponto a ponto entre aparelhos próximos, ou até transferência manual de arquivo. A escolha não afeta nenhuma camada acima.

**Não conhece:** nada. Move sequências de bytes opacas.

---

## Fluxo de convergência

```mermaid
sequenceDiagram
    participant A as Réplica A
    participant M as Mediador
    participant B as Réplica B

    Note over A: sem conectividade · turno da tarde
    A->>A: registra operação no log local
    A->>A: sela com a chave do paciente

    Note over A,M: conectividade retorna
    A->>M: publica envelopes
    M->>M: desduplica e ordena
    M-->>A: marca de progresso

    Note over B: turno da noite
    B->>M: solicita desde a marca conhecida
    M-->>B: envelopes posteriores
    B->>B: abre e verifica integridade
    B->>B: confere lacunas pelo vetor de versão
    B->>B: aplica política por classe de campo
    alt resolve automaticamente
        B->>B: recalcula projeções
    else exige julgamento
        B->>B: encaminha para revisão humana
    end
```

---

## Decisão de merge

```mermaid
flowchart TB
    IN["Operações concorrentes<br/>sobre a mesma entidade"] --> CLS{"Classe do campo"}
    CLS -->|evento imutável| EV["Mantém as duas"]
    CLS -->|atributo descritivo| AT["Último vence<br/>perdedor no log"]
    CLS -->|máquina de estados| ST["Merge sobre o reticulado"]
    CLS -->|emenda| EM["Ambas coexistem"]
    CLS -->|identidade de entidade| ID["Escala para humano"]

    EV --> P["Projeções recalculadas"]
    AT --> P
    ST --> P
    EM --> P
    ID --> H["Decisão registrada<br/>como nova operação"]
    H --> P
```

---

## Situação do paciente

```mermaid
stateDiagram-v2
    [*] --> em_tratamento
    em_tratamento --> finalizado
    em_tratamento --> obito
    finalizado --> em_tratamento : recidiva
    finalizado --> obito
    obito --> [*]
```

`obito` é terminal. Uma réplica atrasada nunca reverte um estado terminal, qualquer que seja o relógio. É o caso em que "último escrito vence" está factualmente errado, e o exemplo mais direto de que convergência não é o mesmo que correção.

---

## Recapitulação

| Camada | Responde a | Mudar esta camada afeta |
|---|---|---|
| 1 · Registro clínico | o que isto significa | apenas o vocabulário do domínio |
| 2 · Replicação | qual é o estado | apenas a resolução de concorrência |
| 3 · Envelope | quem pode ler | apenas a confidencialidade |
| 4 · Troca | como chega lá | apenas a conectividade |

A interface de usuário fica acima da camada 1 e nunca alcança abaixo dela. O mediador fica ao lado da camada 4 e nunca alcança acima dela.

---

## Invariantes

Propriedades que uma implementação conforme não pode violar.

1. Toda escrita é uma operação; nada é atualizado no lugar.
2. Todo estado apresentado é projeção; campo derivado nunca é armazenado.
3. Toda operação identifica autor e réplica de origem, separadamente.
4. O merge é comutativo, associativo e idempotente.
5. Nenhuma operação é descartada em silêncio.
6. O mediador não funde, não decifra e não valida regra clínica.
7. O mediador nunca observa identificador de paciente.
8. A chave de workspace nunca é confiada ao mediador.
9. Uma réplica opera integralmente sem conectividade: autenticação, leitura e escrita.
10. Decisão humana sobre divergência é registrada como operação e replica como qualquer outra.

---

## Fora de escopo

- Rotação de chaves, revogação de acesso e recuperação de credencial
- Poda do log no mediador
- Replicação de conteúdo binário — imagens permanecem locais, apenas seus metadados replicam
- Proteção contra análise de tráfego: horário, volume e origem seguem observáveis
- Tolerância a réplica maliciosa: o modelo assume participantes honestos mas desconectados

## Decisões pendentes

- Poda de operações após confirmação de recebimento por todas as réplicas
- Se o identificador de réplica de origem permanece observável pelo mediador
- Se a transição `finalizado → em_tratamento` é clinicamente correta
