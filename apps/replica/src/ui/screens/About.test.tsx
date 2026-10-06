import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { About } from "./About.js";

describe("About", () => {
  it("states what the app does, since Home no longer carries this text", () => {
    render(<About />);
    expect(
      screen.getByText(
        "Ferramenta clínica para acompanhar a fotobiomodulação (laserterapia) no manejo da " +
          "mucosite oral em pacientes pediátricos oncológicos. Registre pacientes, sessões e " +
          "evolução, e acesse conteúdos de educação em saúde.",
      ),
    ).toBeDefined();
  });

  it("says the data is sealed before it leaves, and that the key never reaches the server", () => {
    render(<About />);

    expect(
      screen.getByText(
        "Os dados deste aparelho são cifrados antes de sair. O mediador guarda e repassa o que " +
          "recebe sem conseguir ler: nem conteúdo clínico, nem nome de paciente, nem quem " +
          "registrou. A chave que abre esses registros fica nos aparelhos da equipe e nunca é " +
          "enviada ao servidor.",
      ),
    ).toBeDefined();
  });
});
