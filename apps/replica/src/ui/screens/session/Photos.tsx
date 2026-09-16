import { type Answered, type PhotoPayload, UNANSWERED } from "@multi-class-crdt/schema-oncolight";
import { useEffect, useState } from "react";
import { getBlob, putBlob } from "../../../drafts/store.js";

const MOMENT_LABELS: Record<PhotoPayload["moment"], string> = {
  antes: "Antes",
  depois: "Depois",
};

const MOMENTS = Object.keys(MOMENT_LABELS) as PhotoPayload["moment"][];

const captureLabelClass =
  "flex h-11 cursor-pointer items-center justify-center rounded-xl border border-border text-sm font-medium text-text";

// Photo capture via <input type="file" capture="environment">, one per moment; works offline, needs no camera permission.
// The binary never enters a sync delta — putBlob stores it by content hash in drafts/store.ts, never src/storage/; only the hash goes into value.
export function Photos({
  value,
  onChange,
}: {
  value: readonly PhotoPayload[];
  onChange: (next: readonly PhotoPayload[]) => void;
}) {
  async function capture(moment: PhotoPayload["moment"], file: File) {
    const contentHash = await putBlob(file);
    const { width, height } = await dimensionsOf(file);
    onChange([...value, { moment, contentHash, width, height, capturedAt: Date.now() }]);
  }

  function remove(index: number) {
    onChange(value.filter((_, i) => i !== index));
  }

  return (
    <div className="space-y-4">
      <p className="text-xs text-text-muted">
        As fotos ficam somente neste aparelho — a sincronização leva apenas o hash de conteúdo,
        nunca os bytes.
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

      {value.length > 0 && (
        <ul className="grid grid-cols-3 gap-2">
          {value.map((photo, index) => (
            <li key={`${photo.contentHash}-${photo.capturedAt}`} className="space-y-1">
              <PhotoThumbnail photo={photo} />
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

// jsdom has no image decoder, and real images can fail to decode too — capture must never throw on this.
// UNANSWERED, not 0, when dimensions can't be measured: 0 would claim a real zero measurement.
async function dimensionsOf(
  file: Blob,
): Promise<{ width: Answered<number>; height: Answered<number> }> {
  if (typeof createImageBitmap !== "function") return { width: UNANSWERED, height: UNANSWERED };
  try {
    const bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    bitmap.close();
    return { width, height };
  } catch {
    return { width: UNANSWERED, height: UNANSWERED };
  }
}

type ThumbnailState =
  | { readonly kind: "loading" }
  | { readonly kind: "missing" }
  | { readonly kind: "ready"; readonly url: string };

/** Renders one stored photo by hash — the only local state here, since getBlob is async. Never reaches onChange. */
function PhotoThumbnail({ photo }: { photo: PhotoPayload }) {
  const [state, setState] = useState<ThumbnailState>({ kind: "loading" });

  useEffect(() => {
    let alive = true;
    let url: string | undefined;
    setState({ kind: "loading" });
    getBlob(photo.contentHash).then((blob) => {
      if (!alive) return;
      if (!blob) {
        setState({ kind: "missing" });
        return;
      }
      url = URL.createObjectURL(blob);
      setState({ kind: "ready", url });
    });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [photo.contentHash]);

  if (state.kind === "missing") {
    return (
      <div className="flex aspect-square items-center justify-center rounded-lg border border-dashed border-border p-1 text-center text-[11px] text-text-muted">
        Registrada em outro aparelho
      </div>
    );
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
