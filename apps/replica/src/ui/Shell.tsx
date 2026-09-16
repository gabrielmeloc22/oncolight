import { BookOpen, Info, Paperclip, Users } from "lucide-react";
import { Link, Outlet, useLocation } from "react-router";

// owns is the set of paths a tab is responsible for, not the one it navigates to — the patient tab lands on Home, while the list lives one level in.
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
    <div className="flex h-full flex-col bg-surface-muted">
      <main className="flex-1 overflow-y-auto pb-20">
        <Outlet />
      </main>
      <nav className="fixed inset-x-0 bottom-0 flex border-t border-border bg-surface">
        {tabs.map(({ to, owns, label, Icon }) => (
          <Link
            key={to}
            to={to}
            aria-current={isActive(pathname, owns) ? "page" : undefined}
            className={`flex flex-1 flex-col items-center gap-1 py-3 text-xs ${
              isActive(pathname, owns) ? "text-brand-600" : "text-text-muted"
            }`}
          >
            <Icon className="h-5 w-5" aria-hidden />
            {label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
