import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { Attachments } from "./Attachments.js";

describe("Attachments", () => {
  it("says the documents have not been provided yet, without naming a fake one", () => {
    render(
      <MemoryRouter>
        <Attachments />
      </MemoryRouter>,
    );

    expect(screen.getByText(/ainda não foram fornecidos/i)).toBeDefined();
    // The design mocks up four documents with sizes and dates; none exist, and
    // none of them may appear until the institution supplies a real file.
    expect(screen.queryByText(/\bKB\b|\bMB\b/)).toBeNull();
    expect(screen.queryByText(/atualizado/i)).toBeNull();
  });

  it("offers no working action while there is nothing to open", () => {
    render(
      <MemoryRouter>
        <Attachments />
      </MemoryRouter>,
    );

    for (const name of ["Visualizar", "Baixar"]) {
      expect(screen.getByRole("button", { name })).toHaveProperty("disabled", true);
    }
    expect(screen.queryByRole("link", { name: /Baixar|Visualizar/ })).toBeNull();
  });
});
