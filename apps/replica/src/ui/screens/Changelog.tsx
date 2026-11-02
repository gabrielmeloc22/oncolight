import { ScreenHeader } from "../ScreenHeader.js";

export function Changelog() {
  return (
    <div>
      <ScreenHeader title="Histórico de atualizações" />

      <div className="px-4 py-5">
        <p className="px-1 text-base text-text-muted leading-6">
          O histórico de versões ainda está em preparação.
        </p>
      </div>
    </div>
  );
}
