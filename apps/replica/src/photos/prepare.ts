import { type Answered, UNANSWERED } from "@multi-class-crdt/schema-oncolight";

/**
 * A photograph is compressed where it is taken, before it is stored or sealed.
 * A phone camera writes several megabytes per shot, and the record has to cross
 * hospital wifi and sit on one small volume, so nothing is ever kept as it came
 * off the sensor.
 *
 * Re-encoding also drops the EXIF block, and with it the coordinates and the
 * camera serial a phone writes into every photograph of a child.
 */

/** The longest edge a stored photograph keeps. Plenty to read a mouth on a phone. */
export const MAX_EDGE = 1600;

/** What the mediador accepts. The ladder below works down until it fits. */
export const MAX_BYTES = 1024 * 1024;

/** Tried in order, and the first that fits is kept, so a small photograph stays sharp. */
const QUALITY = [0.82, 0.65, 0.5, 0.35] as const;

export type Prepared = {
  readonly bytes: Blob;
  /** Of the bytes actually kept, which are not always the ones handed in. */
  readonly width: Answered<number>;
  readonly height: Answered<number>;
};

/** One decoded photograph, drawable more than once without decoding again. */
export type Decoded = {
  readonly width: number;
  readonly height: number;
  draw(width: number, height: number, quality: number): Promise<Blob>;
  close(): void;
};

export type Decoder = (file: Blob) => Promise<Decoded | undefined>;

/** Never scales up: a photograph already under the limit keeps its own size. */
export function fitWithin(
  width: number,
  height: number,
  edge: number,
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= edge || longest === 0) return { width, height };
  const scale = edge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export async function preparePhoto(
  file: Blob,
  decode: Decoder = browserDecoder,
): Promise<Prepared> {
  const image = await decode(file);
  // Nothing that could be decoded, so nothing that could be re-encoded. Kept as
  // it arrived rather than refused: a photograph taken at a bedside is not
  // something to lose to a codec this browser happens not to have.
  if (image === undefined) return { bytes: file, width: UNANSWERED, height: UNANSWERED };

  try {
    const size = fitWithin(image.width, image.height, MAX_EDGE);
    let best: Blob | undefined;
    for (const quality of QUALITY) {
      const candidate = await image.draw(size.width, size.height, quality);
      if (best === undefined || candidate.size < best.size) best = candidate;
      if (candidate.size <= MAX_BYTES) break;
    }

    // Re-encoding a small or already-compressed image can make it bigger, and
    // then the original is the better photograph by both measures.
    if (best === undefined || best.size >= file.size) {
      return { bytes: file, width: image.width, height: image.height };
    }
    return { bytes: best, width: size.width, height: size.height };
  } catch {
    return { bytes: file, width: image.width, height: image.height };
  } finally {
    image.close();
  }
}

const browserDecoder: Decoder = async (file) => {
  if (typeof createImageBitmap !== "function") return undefined;
  try {
    // from-image: a phone writes which way up it was into EXIF, and drawing it
    // without that stores the photograph on its side.
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    return {
      width: bitmap.width,
      height: bitmap.height,
      draw: (width, height, quality) => encode(bitmap, width, height, quality),
      close: () => bitmap.close(),
    };
  } catch {
    return undefined;
  }
};

function encode(
  bitmap: ImageBitmap,
  width: number,
  height: number,
  quality: number,
): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (context === null) return Promise.reject(new Error("photos: no 2d context to draw into"));
  context.drawImage(bitmap, 0, 0, width, height);
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob === null ? reject(new Error("photos: the canvas encoded nothing")) : resolve(blob),
      "image/jpeg",
      quality,
    );
  });
}
