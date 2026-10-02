import QRCode from "qrcode";
import { useEffect, useState } from "react";
import type { Vault } from "../../auth/vault.js";
import { type AdmissionPayload, buildAdmission } from "../../keys/phrase.js";
import { BackLink } from "../BackLink.js";

// pt-BR text below is diacritic-sensitive; tests pin it verbatim.

const GRANT_FAILED =
  "Não foi possível obter um código de admissão do mediador. Verifique a conexão e tente de novo.";

const VOICE_INSTRUCTION =
  "Mostre este código para a câmera do outro aparelho e diga esta frase em voz alta para quem " +
  "está com ele. A frase nunca deve ser digitada a partir desta tela nem enviada pela rede — só " +
  "vale falada, entre vocês dois.";

const GRANT_VALIDITY = "Este código vale por 10 minutos e só pode ser usado uma vez.";

type State =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | { readonly status: "ready"; readonly phrase: string; readonly qrSrc: string };

// Mirrors Login.tsx / sync-context.tsx / keys/phrase.ts: this request must land on the same mediador.
function mediadorBaseUrl(): string {
  return import.meta.env.VITE_MEDIADOR_URL ?? window.location.origin;
}

async function requestGrant(baseUrl: string, token: string): Promise<string | undefined> {
  try {
    const res = await fetch(`${baseUrl}/admissions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return undefined;
    const body = (await res.json()) as { grant?: unknown };
    return typeof body.grant === "string" ? body.grant : undefined;
  } catch {
    return undefined;
  }
}

// SVG as a data URL, not dangerouslySetInnerHTML: the markup never touches the DOM as raw HTML.
async function qrCodeFor(payload: AdmissionPayload): Promise<string> {
  const svg = await QRCode.toString(JSON.stringify(payload), { type: "svg" });
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export function AddDevice({ vault }: { readonly vault: Vault }) {
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    let alive = true;
    (async () => {
      const token = vault.mediadorToken;
      const grant = token ? await requestGrant(mediadorBaseUrl(), token) : undefined;
      if (!grant) {
        if (alive) setState({ status: "error" });
        return;
      }
      const { payload, phrase } = await buildAdmission(vault, grant);
      const qrSrc = await qrCodeFor(payload);
      if (alive) setState({ status: "ready", phrase, qrSrc });
    })();
    return () => {
      alive = false;
    };
  }, [vault]);

  return (
    <div>
      <header className="rounded-b-3xl bg-gradient-to-br from-brand-400 via-brand-500 to-brand-700 p-5 pt-14 text-white">
        <BackLink to="/sync" label="Voltar para a sincronização" onBrand />
        <h1 className="font-display text-2xl">Adicionar aparelho</h1>
      </header>

      <div className="space-y-4 p-4">
        {state.status === "loading" && (
          <p className="text-sm text-text-muted">Preparando o código de admissão...</p>
        )}

        {state.status === "error" && (
          <p role="alert" className="text-sm text-status-deceased">
            {GRANT_FAILED}
          </p>
        )}

        {state.status === "ready" && (
          <>
            <div className="mx-auto w-full max-w-xs rounded-card border border-border bg-white p-4">
              <img src={state.qrSrc} alt="Código QR de admissão" className="h-full w-full" />
            </div>

            <section className="rounded-card border border-border bg-surface p-4 text-center">
              <h2 className="mb-2 text-sm text-text-muted">Frase de admissão</h2>
              <p className="font-display text-xl tracking-wide text-text">{state.phrase}</p>
            </section>

            <p className="text-sm text-text-muted">{VOICE_INSTRUCTION}</p>
            <p className="text-xs text-text-muted">{GRANT_VALIDITY}</p>
          </>
        )}
      </div>
    </div>
  );
}
