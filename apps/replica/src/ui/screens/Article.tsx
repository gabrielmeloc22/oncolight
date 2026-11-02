import { Link, useParams } from "react-router";
import { educationTopics } from "../../content/education.js";

// A pending topic's slug shows the same "em preparação" state as the list, instead of an empty article.
export function Article() {
  const { slug = "" } = useParams();
  const topic = educationTopics.find((t) => t.slug === slug);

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

  return (
    <div className="pb-10">
      {/* Plain header — the gradient is reserved for patient-record screens; an article is content, like Education/Attachments/About. */}
      <header className="px-5 pt-6 pb-5">
        <Link to="/education" className="text-sm text-brand-600">
          ← Educação
        </Link>
        <h1 className="mt-2 font-display text-3xl leading-tight text-text">{topic.title}</h1>
        <p className="mt-2 text-base leading-relaxed text-text-muted">{topic.description}</p>
        <div className="mt-5 h-0.5 w-12 rounded-full bg-brand-500" />
      </header>

      {/* One scrolling page: these passages are short, and splitting them across
          tabs left each screen nearly empty while hiding the rest of the topic. */}
      <article className="px-5">
        {topic.sections.map((section, i) => (
          <section key={section.heading ?? i} className={i === 0 ? "" : "mt-9"}>
            {section.heading && (
              <h2 className="mb-3 font-display text-xl leading-snug text-brand-700">
                {section.heading}
              </h2>
            )}
            {section.paragraphs.map((paragraph, p) => (
              <p
                key={paragraph}
                // The opening passage carries the topic, so it is set a step larger.
                className={`text-text ${
                  i === 0 && p === 0 ? "text-lg leading-8" : "mt-4 text-base leading-7"
                }`}
              >
                {paragraph}
              </p>
            ))}
          </section>
        ))}
      </article>
    </div>
  );
}
