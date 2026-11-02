import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { describe, expect, it } from "vitest";
import { educationTopics } from "../../content/education.js";
import { Article } from "./Article.js";

function renderArticle(slug: string) {
  render(
    <MemoryRouter initialEntries={[`/education/${slug}`]}>
      <Routes>
        <Route path="/education/:slug" element={<Article />} />
      </Routes>
    </MemoryRouter>,
  );
}

function topicWith(predicate: (count: number) => boolean) {
  const topic = educationTopics.find((t) => predicate(t.sections.length));
  if (!topic) throw new Error("no topic matches, so this test would assert nothing");
  return topic;
}

describe("Article", () => {
  it("shows every section of a topic on one page, not one at a time", () => {
    const topic = topicWith((count) => count > 1);
    renderArticle(topic.slug);

    for (const section of topic.sections) {
      if (section.heading) {
        expect(screen.getByRole("heading", { name: section.heading })).toBeDefined();
      }
      for (const paragraph of section.paragraphs) {
        expect(screen.getByText(paragraph)).toBeDefined();
      }
    }
  });

  it("gives a section with no heading of its own no empty heading", () => {
    const topic = topicWith((count) => count === 1);
    const section = topic.sections[0];
    if (!section || section.heading !== undefined) {
      throw new Error("expected a single-section topic whose section carries no heading");
    }
    renderArticle(topic.slug);

    // The topic title is the h1; nothing below it should repeat as an h2.
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(topic.title);
    expect(screen.queryAllByRole("heading", { level: 2 })).toHaveLength(0);
    expect(screen.getByText(section.paragraphs[0] ?? "")).toBeDefined();
  });

  it("says a topic without content is still being prepared", () => {
    const topic = topicWith((count) => count === 0);
    renderArticle(topic.slug);

    expect(screen.getByText("Este conteúdo está em preparação.")).toBeDefined();
  });

  it("does not invent an article for a slug that does not exist", () => {
    renderArticle("nao-existe");

    expect(screen.getByText("Conteúdo não encontrado.")).toBeDefined();
  });
});
