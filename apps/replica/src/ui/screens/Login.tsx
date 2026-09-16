import { newOpId } from "@multi-class-crdt/engine";
import { Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import {
  DEFAULT_ITERATIONS,
  hasVault,
  openVault,
  readVault,
  registerReplica,
  saveVault,
  sealVault,
  type Vault,
} from "../../auth/vault.js";
import { thisReplicaId } from "../../identity.js";
import { Logo } from "../Logo.js";

const INSECURE_ORIGIN =
  "Abra o app por https ou localhost. Neste endereço o navegador não libera a criptografia necessária.";

/** 409 from registerReplica: a device is already registered; this screen can only explain, not self-serve. */
const CLOSED_WORKSPACE =
  "Este aparelho precisa ser admitido a partir de outro aparelho já autorizado. Peça a quem administra o OncoLight na sua equipe.";

const REGISTRATION_FAILED = "Não foi possível concluir. Tente novamente.";

/** No same-origin fallback: mirrors sync-context.tsx's resolution, since bootstrap and later sync must reach the same mediador. */
function mediadorBaseUrl(): string {
  return import.meta.env.VITE_MEDIADOR_URL ?? window.location.origin;
}

// crypto.subtle needs a secure context — getRandomValues still works over plain http, but every key operation throws; checked up front instead of failing mid-enrolment.
function cryptoAvailable(): boolean {
  return typeof crypto !== "undefined" && crypto.subtle !== undefined;
}

/** A typo here seals records under a key nobody knows, with no reset — hence the confirm field and reveal toggle. */
function PasswordField({
  id,
  label,
  reveals,
  value,
  onChange,
  visible,
  onToggle,
}: {
  id: string;
  label: string;
  /** Names this field in the toggle's accessible label. */
  reveals: string;
  value: string;
  onChange: (next: string) => void;
  visible: boolean;
  onToggle: () => void;
}) {
  return (
    <div>
      <label htmlFor={id} className="text-sm">
        {label}
      </label>
      <div className="relative mt-1">
        <input
          id={id}
          type={visible ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          required
          minLength={12}
          className="h-11 w-full rounded-xl border border-border px-3 pr-12"
        />
        <button
          type="button"
          onClick={onToggle}
          aria-label={`${visible ? "Ocultar" : "Mostrar"} ${reveals}`}
          className="absolute inset-y-0 right-0 flex w-12 items-center justify-center text-text-muted"
        >
          {visible ? (
            <EyeOff className="h-5 w-5" aria-hidden />
          ) : (
            <Eye className="h-5 w-5" aria-hidden />
          )}
        </button>
      </div>
    </div>
  );
}

export function Login({ onLogin }: { onLogin: (v: Vault) => void }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [name, setName] = useState("");
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const firstUse = !hasVault();
  const ready = cryptoAvailable();
  const mismatch = firstUse && confirm.length > 0 && confirm !== password;

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    setError(undefined);
    if (firstUse && password !== confirm) {
      setError("As senhas não coincidem.");
      return;
    }
    setBusy(true);
    try {
      if (firstUse) {
        // Generates the key, registers with the mediador, then seals — if registration fails, nothing is persisted.
        const key = new Uint8Array(32);
        crypto.getRandomValues(key);
        const registration = await registerReplica(mediadorBaseUrl(), thisReplicaId());
        if (!registration.ok) {
          setError(registration.reason === "closed" ? CLOSED_WORKSPACE : REGISTRATION_FAILED);
          return;
        }
        const vault: Vault = {
          actorId: newOpId(),
          actorName: name.trim(),
          workspaceKey: btoa(String.fromCharCode(...key)),
          epoch: 0,
          // Sealed with the rest of the vault: no sync before login.
          mediadorToken: registration.token,
        };
        saveVault(await sealVault(password, vault, DEFAULT_ITERATIONS));
        onLogin(vault);
        return;
      }
      const opened = await openVault(password, readVault()!);
      if (!opened) {
        setError("Senha incorreta.");
        return;
      }
      onLogin(opened);
    } catch {
      setError(ready ? "Não foi possível concluir. Tente novamente." : INSECURE_ORIGIN);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={submit}
      className="mx-auto flex h-full max-w-sm flex-col justify-center gap-4 bg-gradient-to-b from-brand-50 to-white p-6"
    >
      <div className="mb-2 flex flex-col items-center gap-3">
        <div className="flex h-20 w-20 items-center justify-center rounded-3xl bg-brand-500 text-white shadow-[0_10px_24px_-8px_rgba(124,92,196,0.5)]">
          <Logo className="h-12 w-12" />
        </div>
        <div className="text-center">
          <h1 className="font-display text-2xl text-brand-700">OncoLight</h1>
          <p className="mt-2 text-sm text-text-muted">Fotobiomodulação em oncologia pediátrica</p>
        </div>
      </div>

      {firstUse && (
        <div className="rounded-card border border-border bg-brand-50 p-4 text-sm">
          <p className="font-medium text-brand-700">Primeiro acesso</p>
          <p className="mt-1 text-text-muted">
            Este aparelho cria o espaço de trabalho do OncoLight. Esta é a conta que administra: os
            próximos aparelhos serão autorizados a partir dela.
          </p>
          <p className="mt-2 text-text-muted">
            A senha não pode ser redefinida. Se ela se perder, os registros guardados neste aparelho
            não poderão mais ser abertos.
          </p>
        </div>
      )}

      {firstUse && (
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
      <p className="-mt-2 text-xs text-text-muted">Mínimo de 12 caracteres.</p>

      {firstUse && (
        <>
          <PasswordField
            id="confirmar-senha"
            label="Confirmar senha"
            reveals="a confirmação"
            value={confirm}
            onChange={setConfirm}
            visible={visible}
            onToggle={() => setVisible(!visible)}
          />
          {mismatch && (
            <p className="-mt-2 text-xs text-status-deceased">As senhas não coincidem.</p>
          )}
        </>
      )}

      {!ready && (
        <p role="alert" className="text-sm text-status-deceased">
          {INSECURE_ORIGIN}
        </p>
      )}

      {error && (
        <p role="alert" className="text-sm text-status-deceased">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={busy || !ready}
        className="h-12 rounded-xl bg-brand-500 font-medium text-white disabled:opacity-60"
      >
        {busy ? "Abrindo..." : firstUse ? "Criar acesso" : "Entrar"}
      </button>

      {!firstUse && (
        <p className="text-xs text-text-muted">
          Esqueceu a senha? Ela não pode ser redefinida: os registros selados neste aparelho não
          poderão mais ser abertos. Se este era o único aparelho registrado, quem administra a
          infraestrutura do OncoLight pode reabrir o cadastro no mediador para que um novo registro
          seja feito; procure essa pessoa.
        </p>
      )}
    </form>
  );
}
