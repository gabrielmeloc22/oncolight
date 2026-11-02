import { ChevronRight, History, Mail, UsersRound } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import logoMark from "../../assets/logo-mark.svg";
import { SUPPORT_EMAIL } from "../../content/team.js";
import { ScreenHeader } from "../ScreenHeader.js";

const DESCRIPTION =
  "Ferramenta digital para acompanhamento clínico da fotobiomodulação no manejo de mucosite " +
  "oral em pacientes pediátricos oncológicos.";

export function About() {
  return (
    <div>
      <ScreenHeader title="Sobre o App" />

      <div className="px-4 py-5">
        <section className="rounded-2xl bg-gradient-to-br from-brand-500 to-brand-700 p-5 text-white">
          <div className="flex items-center gap-3">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white/20">
              <img src={logoMark} alt="" className="h-[30px] w-[30px]" />
            </span>
            <div className="min-w-0">
              <h2 className="font-display font-medium text-xl leading-[30px]">OncoLight</h2>
              <p className="text-xs leading-4 opacity-90">
                Versão {__APP_VERSION__} · Build {__APP_BUILD__}
              </p>
            </div>
          </div>
          <p className="pt-3 text-sm leading-[22.75px] opacity-95">{DESCRIPTION}</p>
        </section>

        <nav className="mt-5 overflow-hidden rounded-2xl border border-border-subtle bg-surface">
          <Row
            to="/about/equipe"
            icon={<UsersRound className="h-5 w-5 text-brand-700" aria-hidden />}
            title="Equipe desenvolvedora"
            detail="Pesquisadores, clínicos e designers"
          />
          <Row
            href={`mailto:${SUPPORT_EMAIL}`}
            icon={<Mail className="h-5 w-5 text-brand-700" aria-hidden />}
            title="Contato e suporte técnico"
            detail={SUPPORT_EMAIL}
          />
          <Row
            to="/about/historico"
            icon={<History className="h-5 w-5 text-brand-700" aria-hidden />}
            title="Histórico de atualizações"
            detail="Changelog completo"
            last
          />
        </nav>

        <p className="pt-6 text-center text-[11px] text-text-faint leading-[16.5px]">
          © 2026 OncoLight · Uso restrito a profissionais de saúde
        </p>
      </div>
    </div>
  );
}

function Row({
  to,
  href,
  icon,
  title,
  detail,
  last = false,
}: {
  to?: string;
  href?: string;
  icon: ReactNode;
  title: string;
  detail: string;
  last?: boolean;
}) {
  const className = `flex w-full items-center gap-3 p-4 text-left ${
    last ? "" : "border-border-subtle border-b"
  }`;
  const body = (
    <>
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[14px] bg-brand-50">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-sm text-text leading-5">{title}</span>
        <span className="block truncate pt-0.5 font-medium text-text-muted text-xs leading-4">
          {detail}
        </span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-text-muted" aria-hidden />
    </>
  );

  return href ? (
    <a href={href} className={className}>
      {body}
    </a>
  ) : (
    <Link to={to ?? "/about"} className={className}>
      {body}
    </Link>
  );
}
