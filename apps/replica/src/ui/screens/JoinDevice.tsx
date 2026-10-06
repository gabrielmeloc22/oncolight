import { createEngine, newOpId } from "@multi-class-crdt/engine";
import { keyFromPhrase, openText, unwrapKey } from "@multi-class-crdt/envelope";
import { createExchange } from "@multi-class-crdt/exchange";
import { actorNames, registerActor, schemaOncoLight } from "@multi-class-crdt/schema-oncolight";
import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_ITERATIONS,
  registerReplica,
  saveVault,
  sealVault,
  type Vault,
} from "../../auth/vault.js";
import { thisReplicaId } from "../../identity.js";
import type { AdmissionPayload } from "../../keys/phrase.js";
import { startQrScan } from "../../keys/qr-scan.js";
import { cryptoDeps, exportWorkspaceKey } from "../../keys/workspace-keys.js";
import { dexieCursorStore } from "../../storage/cursors.js";
import { dexieStore } from "../../storage/dexie.js";
import { PasswordField } from "../PasswordField.js";

// pt-BR text below is diacritic-sensitive; tests pin it verbatim.

const INSECURE_ORIGIN =
  "Abra o app por https ou localhost. Neste endereço o navegador não libera a criptografia necessária.";

const SCAN_INSTRUCTION =
  "Aponte a câmera para o código mostrado no aparelho que já está cadastrado.";

const NOT_AN_INVITATION =
  "Este código não é um código de admissão do OncoLight. Peça o código ao aparelho já cadastrado.";

const PHRASE_MISMATCH =
  "A frase não confere com o código lido. Confirme a frase com quem está no outro aparelho e tente de novo.";

const GRANT_SPENT =
  "Este código já foi usado ou expirou. Peça um novo código no aparelho que já está cadastrado.";

const JOIN_FAILED = "Não foi possível concluir a entrada. Tente novamente.";

const PASSWORD_MISMATCH = "As senhas não coincidem.";

const NAME_REQUIRED = "Informe seu nome.";

// crypto.subtle needs a secure context — this device unwraps a key and seals its own vault on
// first contact, so a plain-http join fails at the first key operation unless checked up front.
function cryptoAvailable(): boolean {
  return typeof crypto !== "undefined" && crypto.subtle !== undefined;
}

// Spoken, so only the words carry meaning. Phone keyboards capitalise the first
// letter and autocorrect dictionary words, and PBKDF2 forgives neither.
function spokenPhrase(typed: string): string {
  return typed.trim().toLowerCase().replace(/\s+/g, " ");
}

type Identity = "self" | "other";

type ScanState =
  | { readonly status: "scanning" }
  | { readonly status: "form"; readonly payload: AdmissionPayload };

function parseAdmissionPayload(text: string): AdmissionPayload | undefined {
  try {
    const v = JSON.parse(text) as Partial<AdmissionPayload>;
    if (
      typeof v.wrappedWorkspaceKey === "string" &&
      typeof v.salt === "string" &&
      typeof v.sealedGrant === "string" &&
      typeof v.actorId === "string" &&
      typeof v.actorName === "string" &&
      typeof v.mediadorUrl === "string" &&
      typeof v.epoch === "number"
    ) {
      return v as AdmissionPayload;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

// Catches this device up with the workspace's log before it is handed to the rest
// of the app, so the check below ever sees what the log already knows — not an
// empty local store — and registerActor only fires for a genuinely new actor.
async function pullAndRegisterActor(vault: Vault, mediadorUrl: string): Promise<void> {
  const engine = await createEngine({
    store: dexieStore(),
    schema: schemaOncoLight,
    actor: vault.actorId as never,
    replica: thisReplicaId(),
  });
  const crypto = cryptoDeps(engine.replication, vault.workspaceKey, vault.epoch);
  const exchange = createExchange({
    replication: engine.replication,
    cursors: dexieCursorStore(),
    token: vault.mediadorToken as string,
    baseUrl: mediadorUrl,
    seal: crypto.seal,
    open: crypto.open,
  });
  try {
    await exchange.requestSince();
    if (!engine.record.select(actorNames()).get().has(vault.actorId)) {
      await engine.record.commit(registerActor(vault.actorId, vault.actorName));
    }
  } finally {
    crypto.dispose();
  }
}

export function JoinDevice({
  onLogin,
  onBack,
}: {
  readonly onLogin: (v: Vault) => void;
  readonly onBack: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [scan, setScan] = useState<ScanState>({ status: "scanning" });
  const [phrase, setPhrase] = useState("");
  const [identity, setIdentity] = useState<Identity>("self");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [scanWarning, setScanWarning] = useState<string>();
  const ready = cryptoAvailable();

  useEffect(() => {
    if (scan.status !== "scanning") return;
    const video = videoRef.current;
    if (!video) return;
    return startQrScan(video, (text) => {
      const payload = parseAdmissionPayload(text);
      if (!payload) {
        setScanWarning(NOT_AN_INVITATION);
        return false;
      }
      setScan({ status: "form", payload });
      return true;
    });
  }, [scan.status]);

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    if (scan.status !== "form") return;
    const { payload } = scan;
    setError(undefined);

    if (identity === "other" && name.trim() === "") {
      setError(NAME_REQUIRED);
      return;
    }
    if (password !== confirm) {
      setError(PASSWORD_MISMATCH);
      return;
    }

    setBusy(true);
    try {
      let workspaceKey: CryptoKey;
      let grant: string;
      try {
        const phraseKey = await keyFromPhrase(
          spokenPhrase(phrase),
          payload.salt,
          DEFAULT_ITERATIONS,
        );
        workspaceKey = await unwrapKey(payload.wrappedWorkspaceKey, phraseKey);
        grant = await openText(payload.sealedGrant, phraseKey);
      } catch {
        setError(PHRASE_MISMATCH);
        return;
      }

      // Redeem before sealing: a vault with no usable token would be stranded, with no retry.
      const registration = await registerReplica(payload.mediadorUrl, thisReplicaId(), grant);
      if (!registration.ok) {
        setError(registration.reason === "denied" ? GRANT_SPENT : JOIN_FAILED);
        return;
      }

      const vault: Vault = {
        actorId: identity === "self" ? payload.actorId : newOpId(),
        actorName: identity === "self" ? payload.actorName : name.trim(),
        workspaceKey: await exportWorkspaceKey(workspaceKey),
        epoch: payload.epoch,
        mediadorToken: registration.token,
        mediadorUrl: payload.mediadorUrl,
      };
      saveVault(await sealVault(password, vault, DEFAULT_ITERATIONS));

      try {
        await pullAndRegisterActor(vault, payload.mediadorUrl);
      } catch {
        // Best-effort: the vault is already valid and registered. The sync that
        // runs right after login retries this.
      }

      onLogin(vault);
    } catch {
      setError(JOIN_FAILED);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <header className="rounded-b-3xl bg-gradient-to-br from-brand-400 via-brand-500 to-brand-700 p-5 pt-14 text-white">
        <button type="button" onClick={onBack} className="mb-1 text-sm text-white underline">
          Voltar
        </button>
        <h1 className="font-display text-2xl">Entrar com código</h1>
      </header>

      <div className="space-y-4 p-4">
        {!ready && (
          <p role="alert" className="text-sm text-status-deceased">
            {INSECURE_ORIGIN}
          </p>
        )}

        {scan.status === "scanning" && (
          <>
            <p className="text-sm text-text-muted">{SCAN_INSTRUCTION}</p>
            {scanWarning && (
              <p role="alert" className="text-sm text-status-deceased">
                {scanWarning}
              </p>
            )}
            <video
              ref={videoRef}
              muted
              autoPlay
              playsInline
              className="w-full rounded-card bg-black"
            >
              <track kind="captions" />
            </video>
          </>
        )}

        {scan.status === "form" && (
          <form onSubmit={submit} className="space-y-4">
            <div>
              <label htmlFor="frase" className="text-sm">
                Frase dita em voz alta
              </label>
              <input
                id="frase"
                value={phrase}
                onChange={(e) => setPhrase(e.target.value)}
                required
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className="mt-1 h-11 w-full rounded-xl border border-border px-3"
              />
            </div>

            <fieldset>
              <legend className="text-sm">Quem é você neste aparelho?</legend>
              <label className="mt-2 flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="identidade"
                  checked={identity === "self"}
                  onChange={() => setIdentity("self")}
                />
                Sou eu mesmo, em outro aparelho
              </label>
              <label className="mt-2 flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="identidade"
                  checked={identity === "other"}
                  onChange={() => setIdentity("other")}
                />
                Sou outra pessoa
              </label>
            </fieldset>

            {identity === "other" && (
              <div>
                <label htmlFor="nome" className="text-sm">
                  Seu nome
                </label>
                <input
                  id="nome"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  className="mt-1 h-11 w-full rounded-xl border border-border px-3"
                />
              </div>
            )}

            <PasswordField
              id="senha"
              label="Senha"
              reveals="a senha"
              value={password}
              onChange={setPassword}
              visible={visible}
              onToggle={() => setVisible(!visible)}
            />
            <PasswordField
              id="confirmar-senha"
              label="Confirmar senha"
              reveals="a confirmação"
              value={confirm}
              onChange={setConfirm}
              visible={visible}
              onToggle={() => setVisible(!visible)}
            />

            {error && (
              <p role="alert" className="text-sm text-status-deceased">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={busy || !ready}
              className="h-12 w-full rounded-xl bg-brand-500 font-medium text-white disabled:opacity-60"
            >
              {busy ? "Entrando..." : "Entrar"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
