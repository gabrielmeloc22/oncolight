import { useState } from "react";
import { Link, useParams } from "react-router";
import { educationTopics } from "../../content/education.js";

// A pending topic's slug shows the same "em preparação" state as the list, instead of an empty article.
export function Article() {
  const { slug = "" } = useParams();
  const topic = educationTopics.find((t) => t.slug === slug);
  const [active, setActive] = useState(0);

  if (!topic) {
    return (
      <div className="p-4">
        <p className="text-sm text-text-muted">Conteúdo não encontrado.</p>
        <Link to="/education" className="mt-4 block text-sm text-brand-600">
          Voltar à educação em saúde
        </Link>
      </div>
    );
  }

  if (topic.sections.length === 0) {
    return (
      <div className="p-4">
        <h1 className="font-display text-2xl">{topic.title}</h1>
        <p className="mt-2 text-sm text-text-muted">Este conteúdo está em preparação.</p>
        <Link to="/education" className="mt-4 block text-sm text-brand-600">
          Voltar à educação em saúde
        </Link>
      </div>
    );
  }

  // noUncheckedIndexedAccess still types this as possibly undefined — clamp and guard rather than assert.
  const clampedActive = Math.min(active, topic.sections.length - 1);
  const section = topic.sections[clampedActive];
  if (!section) return null;
  const hasTabs = topic.sections.length > 1;

  return (
    <div>
      {/* Plain header — the gradient is reserved for patient-record screens; an article is content, like Education/Attachments/About. */}
      <header className="p-4 pt-6">
        <Link to="/education" className="text-sm text-brand-600">
          ← Educação
        </Link>
        <h1 className="mt-1 font-display text-2xl">{topic.title}</h1>
        {topic.unreviewed && (
          <p className="mt-3 rounded-xl border border-border bg-surface-muted px-3 py-2 text-xs text-text-muted">
            Conteúdo provisório: ainda não revisado pela equipe de enfermagem.
          </p>
        )}
      </header>

      <div className="p-4">
        {hasTabs && (
          <nav aria-label="Subtópicos" className="mb-4 flex gap-2 overflow-x-auto">
            {topic.sections.map((s, i) => (
              <button
                key={s.heading}
                type="button"
                onClick={() => setActive(i)}
                aria-current={i === active}
                className={`whitespace-nowrap rounded-full px-4 py-2 text-sm ${
                  i === active ? "bg-brand-500 text-white" : "bg-surface text-text-muted"
                }`}
              >
                {s.heading}
              </button>
            ))}
          </nav>
        )}

        <article className="space-y-3">
          <h2 className="font-display text-lg">{section.heading}</h2>
          {section.paragraphs.map((paragraph) => (
            <p key={paragraph} className="text-sm leading-relaxed text-text">
              {paragraph}
            </p>
          ))}
        </article>
      </div>
    </div>
  );
}
