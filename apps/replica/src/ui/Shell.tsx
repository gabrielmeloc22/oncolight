import { BookOpen, Info, Paperclip, Users } from "lucide-react";
import { Link, Outlet, useLocation } from "react-router";

// owns is the set of paths a tab is responsible for, not the one it navigates to — Paciente lands on Home, while the patient list lives one level in.
const tabs = [
  { to: "/", owns: ["/", "/patients"], label: "Paciente", Icon: Users },
  { to: "/education", owns: ["/education"], label: "Educação", Icon: BookOpen },
  { to: "/attachments", owns: ["/attachments"], label: "Anexos", Icon: Paperclip },
  { to: "/about", owns: ["/about"], label: "Sobre", Icon: Info },
];

function isActive(pathname: string, owns: readonly string[]): boolean {
  return owns.some((p) =>
    p === "/" ? pathname === "/" : pathname === p || pathname.startsWith(`${p}/`),
  );
}

export function Shell() {
  const { pathname } = useLocation();

  return (
    <div className="flex h-full flex-col bg-surface-muted print:h-auto print:bg-white">
      <main className="flex-1 overflow-y-auto pb-20 print:overflow-visible print:pb-0">
        <Outlet />
      </main>
      <nav className="fixed inset-x-0 bottom-0 grid grid-cols-4 gap-1 border-border border-t bg-surface px-2 pt-2 pb-6 print:hidden">
        {tabs.map(({ to, owns, label, Icon }) => {
          const active = isActive(pathname, owns);
          return (
            <Link
              key={to}
              to={to}
              aria-current={active ? "page" : undefined}
              className={`flex flex-col items-center gap-1 rounded-[14px] py-2 font-medium text-[11px] leading-[16.5px] ${
                active ? "bg-brand-50 text-brand-700" : "text-text-faint"
              }`}
            >
              <Icon className="h-5 w-5" aria-hidden />
              {label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
