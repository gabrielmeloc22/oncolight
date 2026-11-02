import { initialsOf, TEAM_INTRO, teamMembers } from "../../content/team.js";
import { ScreenHeader } from "../ScreenHeader.js";

export function Team() {
  return (
    <div>
      <ScreenHeader title="Equipe desenvolvedora" />

      <div className="px-4 py-5">
        <p className="px-1 text-base text-text-muted leading-6">{TEAM_INTRO}</p>

        <ul className="mt-4 overflow-hidden rounded-2xl border border-border-subtle bg-surface">
          {teamMembers.map((member, i) => (
            <li
              key={member.name}
              className={`flex items-center gap-3 p-4 ${
                i === teamMembers.length - 1 ? "" : "border-border-subtle border-b"
              }`}
            >
              <span
                aria-hidden
                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-brand-50 font-medium text-brand-700 text-sm"
              >
                {initialsOf(member.name)}
              </span>
              <span className="min-w-0">
                <span className="block font-medium text-base text-text leading-6">
                  {member.name}
                </span>
                <span className="block text-sm text-text-muted leading-5">{member.role}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
