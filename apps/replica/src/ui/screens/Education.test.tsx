import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { educationTopics } from "../../content/education.js";
import { Education } from "./Education.js";

describe("Education", () => {
  it("lists the topics that have content and marks the rest as pending", () => {
    render(
      <MemoryRouter>
        <Education />
      </MemoryRouter>,
    );

    const link = screen.getByRole("link", { name: /Mucosite oral/i });
    expect(link.getAttribute("href")).toBe("/education/mucosite-oral");

    // Counted from the content itself: a topic gains sections when the nursing
    // team supplies them, and only the link/pending split is this screen's job.
    const withContent = educationTopics.filter((topic) => topic.sections.length > 0);
    const pending = educationTopics.filter((topic) => topic.sections.length === 0);
    expect(withContent.length).toBeGreaterThan(0);
    expect(pending.length).toBeGreaterThan(0);

    expect(screen.getAllByRole("link")).toHaveLength(withContent.length);
    expect(screen.getAllByText("Em preparação")).toHaveLength(pending.length);
    for (const topic of withContent) {
      expect(screen.getByRole("link", { name: new RegExp(topic.title, "i") })).toBeDefined();
    }
  });
});
