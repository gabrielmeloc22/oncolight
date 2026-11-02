import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";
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

beforeEach(() => {
  localStorage.clear();
});

describe("Article", () => {
  it("opens on the first subtopic and names where the reader is", () => {
    const topic = topicWith((count) => count > 1);
    const [first, second] = topic.sections;
    if (!first?.heading || !second) throw new Error("expected a topic with named subtopics");

    renderArticle(topic.slug);

    expect(screen.getByText(`Subtópico 1 de ${topic.sections.length} · ${first.heading}`));
    for (const paragraph of first.paragraphs) {
      expect(screen.getByText(paragraph)).toBeDefined();
    }
    // The other subtopic's prose is reachable, not on screen.
    expect(screen.queryByText(second.paragraphs[0] ?? "")).toBeNull();
  });

  it("moves to another subtopic when its tab is chosen", async () => {
    const topic = topicWith((count) => count > 1);
    const second = topic.sections[1];
    if (!second?.heading) throw new Error("expected a second named subtopic");

    renderArticle(topic.slug);
    await userEvent.click(screen.getByRole("button", { name: second.heading }));

    expect(screen.getByText(second.paragraphs[0] ?? "")).toBeDefined();
    expect(screen.getByText(`Subtópico 2 de ${topic.sections.length} · ${second.heading}`));
  });

  it("cannot go back from the first subtopic, and can go forward", async () => {
    const topic = topicWith((count) => count > 1);
    renderArticle(topic.slug);

    const previous = screen.getByRole("button", { name: /Anterior/ });
    expect(previous).toHaveProperty("disabled", true);

    await userEvent.click(screen.getByRole("button", { name: /Próximo/ }));
    expect(screen.getByText(`Subtópico 2 de ${topic.sections.length}`, { exact: false }));
    expect(screen.getByRole("button", { name: /Anterior/ })).toHaveProperty("disabled", false);
  });

  it("keeps the chosen reading size for the next visit", async () => {
    const topic = topicWith((count) => count > 1);
    const { unmount } = render(
      <MemoryRouter initialEntries={[`/education/${topic.slug}`]}>
        <Routes>
          <Route path="/education/:slug" element={<Article />} />
        </Routes>
      </MemoryRouter>,
    );

    const paragraph = topic.sections[0]?.paragraphs[0] ?? "";
    const before = screen.getByText(paragraph).className;
    await userEvent.click(screen.getByRole("button", { name: "Aumentar o tamanho do texto" }));
    const after = screen.getByText(paragraph).className;
    expect(after).not.toBe(before);

    unmount();
    renderArticle(topic.slug);
    expect(screen.getByText(paragraph).className).toBe(after);
  });

  it("gives a single-subtopic article no tabs and no position line", () => {
    const topic = topicWith((count) => count === 1);
    renderArticle(topic.slug);

    expect(screen.queryByRole("navigation", { name: "Subtópicos" })).toBeNull();
    expect(screen.queryByText(/Subtópico/)).toBeNull();
    expect(screen.getByText(topic.sections[0]?.paragraphs[0] ?? "")).toBeDefined();
  });

  it("says a topic without content is still being prepared, and claims no review", () => {
    const topic = topicWith((count) => count === 0);
    renderArticle(topic.slug);

    expect(screen.getByText("Este conteúdo está em preparação.")).toBeDefined();
    expect(screen.queryByText("Revisado por equipe clínica")).toBeNull();
  });

  it("does not invent an article for a slug that does not exist", () => {
    renderArticle("nao-existe");

    expect(screen.getByText("Conteúdo não encontrado.")).toBeDefined();
  });
});
