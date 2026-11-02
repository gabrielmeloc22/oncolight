import { Info } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import {
  DEFAULT_ITERATIONS,
  openVault,
  readVault,
  registerReplica,
  saveVault,
  sealVault,
  type Vault,
} from "../../auth/vault.js";
import { clearDrafts } from "../../drafts/store.js";
import { thisReplicaId } from "../../identity.js";
import { mediadorBaseUrl } from "../../mediador-url.js";
import { deleteCursorDatabase } from "../../storage/cursors.js";
import { deleteDatabase } from "../../storage/dexie.js";
import { PasswordField } from "../PasswordField.js";
import { ScreenHeader } from "../ScreenHeader.js";

const CLOSED =
  "A equipe já tem um aparelho em uso, então este não consegue se registrar sozinho. " +
  "Peça para alguém que já usa o OncoLight liberar o acesso daqui por código.";

const FAILED = "Não deu para concluir agora. Confira a conexão e tente de novo.";

const CONFIRMATION = "RECOMEÇAR";

export function RecoverAccess({
  vault,
  onVaultChange,
  onBack,
}: {
  readonly vault?: Vault | undefined;
  readonly onVaultChange?: ((v: Vault) => void) | undefined;
  readonly onBack?: (() => void) | undefined;
}) {
  return vault && onVaultChange ? (
    <RegisterAgain vault={vault} onVaultChange={onVaultChange} />
  ) : (
    <StartOver onBack={onBack} />
  );
}

function RegisterAgain({
  vault,
  onVaultChange,
}: {
  readonly vault: Vault;
  readonly onVaultChange: (v: Vault) => void;
}) {
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function confirm(ev: React.FormEvent) {
    ev.preventDefault();
    setError(undefined);
    setBusy(true);
    try {
      const stored = readVault();
      if (!stored || !(await openVault(password, stored))) {
        setError("Senha incorreta.");
        return;
      }
      const registration = await registerReplica(mediadorBaseUrl(), thisReplicaId());
      if (!registration.ok) {
        setError(registration.reason === "closed" ? CLOSED : FAILED);
        return;
      }
      const next: Vault = { ...vault, mediadorToken: registration.token };
      saveVault(await sealVault(password, next, DEFAULT_ITERATIONS));
      onVaultChange(next);
      navigate("/sync");
    } catch {
      setError(FAILED);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <ScreenHeader title="Registrar este aparelho" />
      <div className="space-y-4 p-4">
        <p className="px-1 text-sm text-text-body leading-6">
          Registrar liga este aparelho aos outros da equipe: o que está guardado aqui passa a ser
          enviado, e o que foi registrado nos outros chega até aqui.
        </p>

        <Note title="Antes de confirmar">
          Nada guardado aqui é apagado. Se a equipe já tiver outro aparelho em uso, o registro é
          recusado e vai ser preciso um código de acesso.
        </Note>

        {confirming ? (
          <form onSubmit={confirm} className="space-y-4">
            <PasswordField
              id="senha-registro"
              label="Confirme sua senha"
              reveals="a senha"
              value={password}
              onChange={setPassword}
              visible={visible}
              onToggle={() => setVisible(!visible)}
            />
            {error && <Alert>{error}</Alert>}
            <Primary disabled={busy || password === ""}>
              {busy ? "Registrando..." : "Confirmar registro"}
            </Primary>
          </form>
        ) : (
          <Primary onClick={() => setConfirming(true)}>Registrar este aparelho</Primary>
        )}
      </div>
    </div>
  );
}

function StartOver({ onBack }: { readonly onBack?: (() => void) | undefined }) {
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function reset(ev: React.FormEvent) {
    ev.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      localStorage.removeItem("oncolight.cofre");
      await clearDrafts();
      await deleteDatabase();
      await deleteCursorDatabase();
      location.reload();
    } catch {
      setError(FAILED);
      setBusy(false);
    }
  }

  return (
    <div>
      <ScreenHeader title="Esqueci minha senha" onBack={onBack} />
      <div className="space-y-4 p-4">
        <p className="px-1 text-sm text-text-body leading-6">
          Tudo bem, isso acontece. A senha não pode ser recuperada, mas resolver é simples: alguém
          da equipe libera um novo acesso para este aparelho e você volta a usar o OncoLight
          normalmente.
        </p>

        <p className="px-1 text-sm text-text-muted leading-6">
          A senha é o que abre os registros guardados neste aparelho, e não existe cópia dela em
          lugar nenhum. É por isso que ela não pode ser redefinida.
        </p>

        <Note title="O que acontece ao começar de novo">
          Os registros que já foram enviados voltam sozinhos assim que o novo acesso for liberado.
          Só o que foi anotado aqui e ainda não saiu deste aparelho não tem como voltar.
        </Note>

        {confirming ? (
          <form onSubmit={reset} className="space-y-4">
            <label htmlFor="confirmar-recomecar" className="block text-sm">
              Para confirmar, digite {CONFIRMATION}
            </label>
            <input
              id="confirmar-recomecar"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              className="h-12 w-full rounded-[14px] bg-field px-3"
            />
            {error && <Alert>{error}</Alert>}
            <Primary destructive disabled={busy || typed.trim() !== CONFIRMATION}>
              {busy ? "Preparando..." : "Confirmar e começar de novo"}
            </Primary>
          </form>
        ) : (
          <Primary destructive onClick={() => setConfirming(true)}>
            Começar de novo neste aparelho
          </Primary>
        )}
      </div>
    </div>
  );
}

function Note({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3 rounded-2xl border border-border-subtle bg-brand-50 p-4">
      <Info className="h-5 w-5 shrink-0 text-brand-700" aria-hidden />
      <div className="min-w-0 text-sm leading-6">
        <p className="font-medium text-text">{title}</p>
        <p className="pt-1 text-text-muted">{children}</p>
      </div>
    </div>
  );
}

function Alert({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="text-sm text-danger">
      {children}
    </p>
  );
}

function Primary({
  children,
  onClick,
  disabled = false,
  destructive = false,
}: {
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  destructive?: boolean;
}) {
  return (
    <button
      type={onClick ? "button" : "submit"}
      onClick={onClick}
      disabled={disabled}
      className={`h-12 w-full rounded-[14px] font-medium text-sm text-white leading-5 disabled:opacity-60 ${
        destructive ? "bg-danger" : "bg-brand-500"
      }`}
    >
      {children}
    </button>
  );
}
