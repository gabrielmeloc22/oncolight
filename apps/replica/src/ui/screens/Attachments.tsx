// TCLE and parecer ético don't exist yet — shows the shape a real document will use, instead of an invented PDF.
export function Attachments() {
  return (
    <div className="p-4">
      <header className="mb-4">
        <h1 className="font-display text-2xl">Anexos</h1>
        <p className="text-sm text-text-muted">Documentos administrativos e éticos</p>
      </header>

      <div className="rounded-card border border-dashed border-border bg-surface p-4">
        <p className="text-sm text-text-muted">
          Os documentos institucionais (como TCLE, parecer ético e protocolos) ainda não foram
          fornecidos. Assim que estiverem disponíveis, cada um aparecerá aqui neste formato.
        </p>

        <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-text-muted">
          <dt>Versão</dt>
          <dd>—</dd>
          <dt>Data</dt>
          <dd>—</dd>
        </dl>

        <div className="mt-4 flex gap-2">
          <button
            type="button"
            disabled
            className="flex-1 rounded-xl border border-border py-2 text-sm text-text-muted disabled:opacity-50"
          >
            Abrir
          </button>
          <button
            type="button"
            disabled
            className="flex-1 rounded-xl border border-border py-2 text-sm text-text-muted disabled:opacity-50"
          >
            Baixar
          </button>
        </div>
      </div>
    </div>
  );
}
