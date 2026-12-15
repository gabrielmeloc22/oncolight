import type { PhotoPayload } from "@multi-class-crdt/schema-oncolight";
import { useEffect, useState } from "react";
import { getBlob, putBlob } from "../../../drafts/store.js";
import { usePatientCrypto } from "../../../engine-context.js";
import { preparePhoto } from "../../../photos/prepare.js";
import { usePhotoFetch } from "../../../sync-context.js";

const MOMENT_LABELS: Record<PhotoPayload["moment"], string> = {
  antes: "Antes",
  depois: "Depois",
};

const MOMENTS = Object.keys(MOMENT_LABELS) as PhotoPayload["moment"][];

const CAPTURE_FAILED = "Não foi possível guardar a foto agora. Tente de novo.";

const captureLabelClass =
  "flex h-11 cursor-pointer items-center justify-center rounded-xl border border-border text-sm font-medium text-text";

// Photo capture via <input type="file" capture="environment">, one per moment; works offline, needs no camera permission.
// The binary never enters a sync delta — putBlob stores it by content hash in drafts/store.ts, never src/storage/; only the hash goes into value.
export function Photos({
  patientId,
  value,
  onChange,
}: {
  patientId: string;
  value: readonly PhotoPayload[];
  onChange: (next: readonly PhotoPayload[]) => void;
}) {
  const crypto = usePatientCrypto();
  const [error, setError] = useState<string>();

  // Compressed, then sealed under this patient's key, and only then stored: the
  // hash names the sealed bytes, so what sits here, what the mediador carries
  // and what another device fetches are all the same thing.
  async function capture(moment: PhotoPayload["moment"], file: File) {
    setError(undefined);
    if (crypto === undefined) {
      setError(CAPTURE_FAILED);
      return;
    }
    try {
      const prepared = await preparePhoto(file);
      const sealed = await crypto.seal(
        patientId,
        new Uint8Array(await prepared.bytes.arrayBuffer()),
      );
      const contentHash = await putBlob(new Blob([sealed]));
      onChange([
        ...value,
        {
          moment,
          contentHash,
          width: prepared.width,
          height: prepared.height,
          capturedAt: Date.now(),
        },
      ]);
    } catch {
      // Sealing can only fail with no key for this patient, which the record
      // always carries. Saying so beats storing one nobody else could open.
      setError(CAPTURE_FAILED);
    }
  }

  function remove(index: number) {
    onChange(value.filter((_, i) => i !== index));
  }

  return (
    <div className="space-y-4">
      <p className="text-xs text-text-muted">
        As fotos vão para os outros aparelhos da equipe, fechadas com a chave do paciente. Nem o
        servidor consegue abri-las.
      </p>

      <div className="grid grid-cols-2 gap-2">
        {MOMENTS.map((moment) => (
          <label key={moment} className={captureLabelClass}>
            {MOMENT_LABELS[moment]}
            <input
              type="file"
              accept="image/*"
              capture="environment"
              className="sr-only"
              onChange={(e) => {
                const input = e.currentTarget;
                const file = input.files?.[0];
                input.value = "";
                if (file) void capture(moment, file);
              }}
            />
          </label>
        ))}
      </div>

      {error !== undefined && (
        <p role="alert" className="text-danger text-xs">
          {error}
        </p>
      )}

      {value.length > 0 && (
        <ul className="grid grid-cols-3 gap-2">
          {value.map((photo, index) => (
            <li key={`${photo.contentHash}-${photo.capturedAt}`} className="space-y-1">
              <PhotoThumbnail photo={photo} patientId={patientId} />
              <div className="flex items-center justify-between text-[11px] text-text-muted">
                <span>{MOMENT_LABELS[photo.moment]}</span>
                <button type="button" onClick={() => remove(index)} className="text-text-muted">
                  Remover
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type ThumbnailState =
  | { readonly kind: "loading" }
  | { readonly kind: "missing" }
  | { readonly kind: "unreadable" }
  | { readonly kind: "ready"; readonly url: string };

/** Renders one stored photo by hash — the only local state here, since getBlob is async. Never reaches onChange. */
function PhotoThumbnail({ photo, patientId }: { photo: PhotoPayload; patientId: string }) {
  const crypto = usePatientCrypto();
  const fetchPhoto = usePhotoFetch();
  const [state, setState] = useState<ThumbnailState>({ kind: "loading" });

  useEffect(() => {
    let alive = true;
    let url: string | undefined;
    setState({ kind: "loading" });

    async function show(): Promise<ThumbnailState> {
      // Fetched here and nowhere else: the record names every photograph the
      // team ever took, and this is the moment one of them is worth bytes.
      let sealed = await getBlob(photo.contentHash);
      if (sealed === undefined && fetchPhoto !== undefined) {
        if (await fetchPhoto(photo.contentHash)) sealed = await getBlob(photo.contentHash);
      }
      if (sealed === undefined) return { kind: "missing" };
      if (crypto === undefined) return { kind: "unreadable" };
      const bytes = await crypto.open(patientId, new Uint8Array(await sealed.arrayBuffer()));
      // The type is restored here: what is stored carries none, being ciphertext.
      url = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
      return { kind: "ready", url };
    }

    show()
      .catch((): ThumbnailState => ({ kind: "unreadable" }))
      .then((next) => {
        if (alive) {
          setState(next);
          return;
        }
        if (url) URL.revokeObjectURL(url);
      });

    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [photo.contentHash, patientId, crypto, fetchPhoto]);

  if (state.kind === "missing") {
    return <Placeholder>Registrada em outro aparelho</Placeholder>;
  }

  if (state.kind === "unreadable") {
    return <Placeholder>Não foi possível abrir</Placeholder>;
  }

  if (state.kind === "ready") {
    return (
      <img
        src={state.url}
        alt={`Foto (${MOMENT_LABELS[photo.moment]})`}
        className="aspect-square w-full rounded-lg object-cover"
      />
    );
  }

  return <div className="aspect-square rounded-lg bg-surface-muted" aria-hidden />;
}

function Placeholder({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex aspect-square items-center justify-center rounded-lg border border-border border-dashed p-1 text-center text-[11px] text-text-muted">
      {children}
    </div>
  );
}
