import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { SUPPORT_EMAIL } from "../../content/team.js";
import { About } from "./About.js";

function renderAbout() {
  render(
    <MemoryRouter>
      <About />
    </MemoryRouter>,
  );
}

describe("About", () => {
  // Home no longer carries either sentence, so this screen is the only place
  // that says what the app is for and who may use it.
  it("states what the app does, and that its use is restricted", () => {
    renderAbout();

    expect(
      screen.getByText(
        "Ferramenta digital para acompanhamento clínico da fotobiomodulação no manejo de mucosite " +
          "oral em pacientes pediátricos oncológicos.",
      ),
    ).toBeDefined();
    expect(screen.getByText(/Uso restrito a profissionais de saúde/)).toBeDefined();
  });

  it("names the build it is running, rather than a number written by hand", () => {
    renderAbout();
    // Asserting the injected values, so a broken define shows up here and not
    // only as a wrong number on a screen nobody reads closely.
    expect(screen.getByText(`Versão ${__APP_VERSION__} · Build ${__APP_BUILD__}`)).toBeDefined();
    expect(__APP_VERSION__).not.toBe("0.0.0");
  });

  it("reaches the team and the changelog, and opens support in a mail client", () => {
    renderAbout();

    expect(screen.getByRole("link", { name: /Equipe desenvolvedora/ }).getAttribute("href")).toBe(
      "/about/equipe",
    );
    expect(
      screen.getByRole("link", { name: /Histórico de atualizações/ }).getAttribute("href"),
    ).toBe("/about/historico");
    expect(screen.getByRole("link", { name: /Contato e suporte/ }).getAttribute("href")).toBe(
      `mailto:${SUPPORT_EMAIL}`,
    );
  });
});
