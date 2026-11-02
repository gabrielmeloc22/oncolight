import { Download, Eye, FileText } from "lucide-react";
import { ScreenHeader } from "../ScreenHeader.js";

export function Attachments() {
  return (
    <div>
      <ScreenHeader title="Anexos" subtitle="Documentos administrativos e éticos" />

      <div className="p-4">
        <div className="rounded-2xl border border-border-subtle bg-surface p-4">
          <div className="flex items-start gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] bg-brand-50">
              <FileText className="h-5 w-5 text-brand-700" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm text-text leading-[17.5px]">
                Nenhum documento institucional disponível
              </p>
              <p className="pt-1 text-text-muted text-xs leading-4">
                TCLE, parecer ético e protocolos ainda não foram fornecidos
              </p>
            </div>
          </div>

          <p className="pt-3 text-sm text-text-muted leading-5">
            Assim que a instituição fornecer cada documento, ele aparecerá aqui neste formato, com
            tipo, tamanho e data da última atualização.
          </p>

          <div className="flex gap-2 pt-3">
            <button
              type="button"
              disabled
              className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-[14px] bg-surface-muted font-medium text-sm text-text-body leading-5 disabled:opacity-50"
            >
              <Eye className="h-4 w-4" aria-hidden />
              Visualizar
            </button>
            <button
              type="button"
              disabled
              className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-[14px] bg-brand-500 font-medium text-sm text-white leading-5 disabled:opacity-50"
            >
              <Download className="h-4 w-4" aria-hidden />
              Baixar
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
