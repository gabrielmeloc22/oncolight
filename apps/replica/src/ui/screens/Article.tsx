import { ArrowLeft, ChevronLeft, ChevronRight, Minus, Plus } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { educationTopics } from "../../content/education.js";
import {
  readTextSize,
  saveTextSize,
  stepTextSize,
  TEXT_SIZE_CLASS,
  type TextSize,
} from "./article-text-size.js";

// A pending topic's slug shows the same "em preparação" state as the list, instead of an empty article.
export function Article() {
  const { slug = "" } = useParams();
  const navigate = useNavigate();
  const topic = educationTopics.find((t) => t.slug === slug);
  const [active, setActive] = useState(0);
  const [textSize, setTextSize] = useState<TextSize>(readTextSize);

  function changeTextSize(direction: 1 | -1): void {
    const next = stepTextSize(textSize, direction);
    setTextSize(next);
    saveTextSize(next);
  }

  if (!topic) {
    return (
      <div className="p-4">
        <p className="text-sm text-text-muted">Conteúdo não encontrado.</p>
        <Link to="/education" className="mt-4 block text-brand-600 text-sm">
          Voltar à educação em saúde
        </Link>
      </div>
    );
  }

  const total = topic.sections.length;
  // noUncheckedIndexedAccess still types this as possibly undefined — clamp rather than assert.
  const current = Math.min(active, Math.max(total - 1, 0));
  const section = topic.sections[current];

  return (
    <div>
      <header className="flex items-center justify-between border-border-subtle border-b bg-surface px-5 pt-14 pb-3">
        <button
          type="button"
          aria-label="Voltar"
          onClick={() => navigate(-1)}
          className="-ml-2 flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
        >
          <ArrowLeft className="h-5 w-5 text-text-body" aria-hidden />
        </button>

        <p className="text-sm text-text-muted leading-5">Artigo</p>

        <div className="flex items-center rounded-full bg-border-subtle">
          <button
            type="button"
            aria-label="Diminuir o tamanho do texto"
            onClick={() => changeTextSize(-1)}
            className="flex h-8 w-8 items-center justify-center rounded-full"
          >
            <Minus className="h-4 w-4 text-text-body" aria-hidden />
          </button>
          <span className="w-5 text-center text-text-muted text-xs leading-4">A</span>
          <button
            type="button"
            aria-label="Aumentar o tamanho do texto"
            onClick={() => changeTextSize(1)}
            className="flex h-8 w-8 items-center justify-center rounded-full"
          >
            <Plus className="h-4 w-4 text-text-body" aria-hidden />
          </button>
        </div>
      </header>

      <div className="px-4 pt-4">
        <div className="flex h-[162px] items-center justify-center rounded-2xl bg-brand-50 px-4">
          <p className="text-center text-brand-700/70 text-sm leading-5">{topic.title}</p>
        </div>
      </div>

      <div className="px-5 pt-5">
        <h1 className="font-display font-medium text-[22px] text-text leading-[33px]">
          {topic.title}
        </h1>
        {total > 0 && (
          <p className="pt-1 text-[13px] text-text-muted leading-[19.5px]">
            Revisado por equipe clínica
          </p>
        )}
      </div>

      {total === 0 ? (
        <div className="px-5 pt-5">
          <p className="text-sm text-text-muted">Este conteúdo está em preparação.</p>
        </div>
      ) : (
        <>
          {total > 1 && (
            <nav aria-label="Subtópicos" className="flex gap-2 overflow-x-auto px-4 pt-4 pb-1">
              {topic.sections.map((s, i) => (
                <button
                  key={s.heading ?? i}
                  type="button"
                  onClick={() => setActive(i)}
                  aria-current={i === current}
                  className={`shrink-0 whitespace-nowrap rounded-full px-3.5 py-2 font-medium text-sm leading-5 ${
                    i === current ? "bg-brand-500 text-white" : "bg-border-subtle text-text-soft"
                  }`}
                >
                  {s.heading}
                </button>
              ))}
            </nav>
          )}

          {section?.heading && (
            <p className="px-5 pt-2 text-[13px] text-brand-700 leading-[19.5px]">
              Subtópico {current + 1} de {total} · {section.heading}
            </p>
          )}

          <article className="p-5">
            {section?.paragraphs.map((paragraph, p) => (
              <p
                key={paragraph}
                className={`text-text-body ${p === 0 ? "" : "pt-4"} ${TEXT_SIZE_CLASS[textSize]}`}
              >
                {paragraph}
              </p>
            ))}

            {total > 1 && (
              <div className="flex items-center justify-between pt-8">
                <button
                  type="button"
                  onClick={() => setActive(current - 1)}
                  disabled={current === 0}
                  className={`flex items-center gap-1 font-medium text-sm leading-5 ${
                    current === 0 ? "text-text-disabled" : "text-brand-700"
                  }`}
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden />
                  Anterior
                </button>
                <button
                  type="button"
                  onClick={() => setActive(current + 1)}
                  disabled={current === total - 1}
                  className={`flex items-center gap-1 font-medium text-sm leading-5 ${
                    current === total - 1 ? "text-text-disabled" : "text-brand-700"
                  }`}
                >
                  Próximo
                  <ChevronRight className="h-4 w-4" aria-hidden />
                </button>
              </div>
            )}
          </article>
        </>
      )}
    </div>
  );
}
