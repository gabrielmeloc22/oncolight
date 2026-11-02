import { BookOpen, ChevronRight } from "lucide-react";
import { Link } from "react-router";
import { educationTopics } from "../../content/education.js";
import { ScreenHeader } from "../ScreenHeader.js";

export function Education() {
  return (
    <div>
      <ScreenHeader title="Educação em Saúde" subtitle="Conteúdos, protocolos e referências" />

      <div className="p-4">
        <ul className="grid grid-cols-2 gap-3">
          {educationTopics.map((topic) => (
            <li key={topic.slug}>
              <Link
                to={`/education/${topic.slug}`}
                className="flex h-full min-h-[170px] flex-col gap-3 rounded-2xl border border-border-subtle bg-surface p-3"
              >
                <span className="flex h-[87px] w-full items-center justify-center rounded-[14px] bg-brand-50">
                  <BookOpen className="h-6 w-6 text-brand-700" aria-hidden />
                </span>

                <span className="flex-1">
                  <span className="block font-medium text-sm text-text leading-[17.5px]">
                    {topic.title}
                  </span>
                  <span className="mt-1 line-clamp-2 block font-medium text-[11px] text-text-muted leading-[16.5px]">
                    {topic.description}
                  </span>
                </span>

                <span className="flex items-center font-medium text-brand-700 text-xs leading-4">
                  Abrir
                  <ChevronRight className="ml-0.5 h-3 w-3" aria-hidden />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
