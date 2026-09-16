import { Link } from "react-router";
import { educationTopics } from "../../content/education.js";

// A topic with no sections shows as pending, not a link to an empty article.
// The ninth carries unreviewed and says so here too — an ordinary link among "Em preparação" cards would read as finished, but it's unchecked AI-generated prose.
export function Education() {
  return (
    <div className="p-4">
      <header className="mb-4">
        <h1 className="font-display text-2xl">Educação em saúde</h1>
        <p className="text-sm text-text-muted">Conteúdos, protocolos e referências</p>
      </header>

      <ul className="space-y-2">
        {educationTopics.map((topic) => (
          <li key={topic.slug}>
            {topic.sections.length > 0 ? (
              <Link
                to={`/education/${topic.slug}`}
                className="block rounded-card border border-border bg-surface p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="font-medium">{topic.title}</p>
                  {topic.unreviewed && (
                    <span className="whitespace-nowrap rounded-full border border-border px-2 py-0.5 text-xs text-text-muted">
                      Conteúdo provisório
                    </span>
                  )}
                </div>
                <p className="text-sm text-text-muted">{topic.description}</p>
              </Link>
            ) : (
              <div className="rounded-card border border-border bg-surface-muted p-4">
                <div className="flex items-start justify-between gap-2">
                  <p className="font-medium text-text-muted">{topic.title}</p>
                  <span className="whitespace-nowrap rounded-full border border-border px-2 py-0.5 text-xs text-text-muted">
                    Em preparação
                  </span>
                </div>
                <p className="text-sm text-text-muted">{topic.description}</p>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
