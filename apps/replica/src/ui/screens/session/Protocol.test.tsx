import { type ApplicationPayload, LASER_SITES } from "@multi-class-crdt/schema-oncolight";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { Protocol } from "./Protocol.js";

/** Drives the controlled component the way SessionForm does. */
function Harness({ initial = [] }: { initial?: readonly ApplicationPayload[] }) {
  const [value, setValue] = useState<readonly ApplicationPayload[]>(initial);
  return (
    <>
      <Protocol value={value} onChange={setValue} />
      <output data-testid="sites">{value.map((a) => a.site).join("|")}</output>
    </>
  );
}

const sites = () => screen.getByTestId("sites").textContent;

describe("Protocol", () => {
  it("opens with no site, instead of a blank form for every site in the catalog", () => {
    render(<Harness />);

    expect(screen.getByText("Nenhum sítio adicionado ainda.")).toBeDefined();
    expect(sites()).toBe("");
    // The catalog is reachable, just not rendered as forms.
    expect(screen.getAllByRole("option").length).toBeGreaterThan(LASER_SITES.length);
  });

  it("adds only the site that was chosen", async () => {
    render(<Harness />);
    const chosen = LASER_SITES[1] ?? "";

    await userEvent.selectOptions(screen.getByLabelText("Adicionar sítio"), chosen);

    expect(sites()).toBe(chosen);
    expect(screen.queryByText("Nenhum sítio adicionado ainda.")).toBeNull();
  });

  it("stops offering a site that is already on the form", async () => {
    render(<Harness />);
    const chosen = LASER_SITES[0] ?? "";

    await userEvent.selectOptions(screen.getByLabelText("Adicionar sítio"), chosen);

    const offered = screen.getAllByRole("option").map((o) => (o as HTMLOptionElement).value);
    expect(offered).not.toContain(chosen);
  });

  it("removes a site without disturbing the others", async () => {
    render(<Harness />);
    const [first, second] = [LASER_SITES[0] ?? "", LASER_SITES[1] ?? ""];

    await userEvent.selectOptions(screen.getByLabelText("Adicionar sítio"), first);
    await userEvent.selectOptions(screen.getByLabelText("Adicionar sítio"), second);
    expect(sites()).toBe(`${first}|${second}`);

    await userEvent.click(screen.getByRole("button", { name: `Remover ${first}` }));

    expect(sites()).toBe(second);
  });

  it("names a custom site so none reaches the record unnamed", async () => {
    render(<Harness />);

    await userEvent.selectOptions(screen.getByLabelText("Adicionar sítio"), "__custom__");

    expect(sites()).toBe("Sítio personalizado 1");
    // Only a custom site exposes its name for editing.
    expect(screen.getByLabelText("Nome do sítio")).toBeDefined();
  });

  it("records aPDT as the application type, and only one type at a time", async () => {
    render(<Harness />);
    await userEvent.selectOptions(screen.getByLabelText("Adicionar sítio"), LASER_SITES[0] ?? "");

    await userEvent.click(screen.getByRole("button", { name: "Vermelho (660 nm)" }));
    await userEvent.click(screen.getByRole("button", { name: "aPDT" }));

    expect(screen.getByRole("button", { name: "aPDT" })).toHaveProperty("ariaPressed", "true");
    expect(screen.getByRole("button", { name: "Vermelho (660 nm)" })).toHaveProperty(
      "ariaPressed",
      "false",
    );
  });

  it("offers the cheek sites under the name the team actually says", () => {
    render(<Harness />);

    const offered = screen.getAllByRole("option").map((o) => (o as HTMLOptionElement).value);

    expect(offered).toContain("Bochecha D");
    expect(offered).toContain("Bochecha E");
    expect(offered.filter((site) => site.startsWith("Mucosa jugal"))).toEqual([]);
  });
});
