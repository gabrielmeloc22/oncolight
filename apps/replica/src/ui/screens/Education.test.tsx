import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { educationTopics } from "../../content/education.js";
import { Education } from "./Education.js";

describe("Education", () => {
  it("opens every topic, including one whose content is not written yet", () => {
    render(
      <MemoryRouter>
        <Education />
      </MemoryRouter>,
    );

    const pending = educationTopics.filter((topic) => topic.sections.length === 0);
    expect(pending.length).toBeGreaterThan(0);

    // Counted from the content itself, so adding a topic does not break this.
    expect(screen.getAllByRole("link")).toHaveLength(educationTopics.length);
    for (const topic of educationTopics) {
      const link = screen.getByRole("link", { name: new RegExp(topic.title, "i") });
      expect(link.getAttribute("href")).toBe(`/education/${topic.slug}`);
    }
  });

  it("shows each topic's description so the cards are not just titles", () => {
    render(
      <MemoryRouter>
        <Education />
      </MemoryRouter>,
    );

    for (const topic of educationTopics) {
      expect(screen.getByText(topic.description)).toBeDefined();
    }
  });
});
