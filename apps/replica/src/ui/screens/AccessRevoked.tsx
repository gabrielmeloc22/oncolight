import { ShieldOff } from "lucide-react";

/**
 * The end of the line for this install, on purpose. Returning to the login
 * screen would ask for a password that no longer opens anything and explain
 * nothing about why.
 */
export function AccessRevoked() {
  return (
    <div className="flex h-full flex-col justify-center bg-gradient-to-b from-brand-50 to-white px-7 py-8">
      <div className="mx-auto flex w-full max-w-sm flex-col gap-4">
        <div className="flex flex-col items-center gap-4">
          <div className="flex h-20 w-20 items-center justify-center rounded-[24px] bg-danger text-white">
            <ShieldOff className="h-9 w-9" aria-hidden />
          </div>
          <h1 className="font-display font-medium text-[26px] text-text leading-8 tracking-[-0.3px]">
            Acesso retirado
          </h1>
        </div>

        <p className="text-center text-sm text-text-body leading-6">
          A equipe retirou o acesso deste aparelho ao OncoLight. Os registros que estavam guardados
          aqui foram apagados.
        </p>

        <div className="rounded-card border border-border bg-surface p-4 text-sm leading-6">
          <p className="text-text-muted">
            Tudo o que este aparelho já tinha enviado continua nos outros aparelhos da equipe. O que
            ainda não tinha sido enviado não fica.
          </p>
          <p className="pt-2 text-text-muted">
            Se isso não era esperado, fale com quem cuida do OncoLight na equipe.
          </p>
        </div>
      </div>
    </div>
  );
}
