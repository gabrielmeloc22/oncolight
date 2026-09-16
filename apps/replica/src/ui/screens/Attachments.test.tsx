import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Attachments } from "./Attachments.js";

describe("Attachments", () => {
  it("says the documents have not been provided yet and shows the expected shape, without any fake document", () => {
    render(<Attachments />);

    expect(screen.getByText(/ainda não foram fornecidos/i)).toBeDefined();

    expect(screen.getByText("Versão")).toBeDefined();
    expect(screen.getByText("Data")).toBeDefined();
    const openButton = screen.getByRole("button", { name: "Abrir" }) as HTMLButtonElement;
    const downloadButton = screen.getByRole("button", { name: "Baixar" }) as HTMLButtonElement;
    expect(openButton.disabled).toBe(true);
    expect(downloadButton.disabled).toBe(true);
  });
});
