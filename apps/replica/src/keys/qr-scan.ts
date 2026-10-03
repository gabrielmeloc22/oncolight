import jsQR from "jsqr";

/**
 * Polls the camera through `video` via a hidden canvas until `onDecode` returns
 * true (its text was accepted) or the caller stops it — a decode that returns
 * false, an unrelated QR anywhere in the ward, keeps the loop running. Returns
 * the stop function. No network, no worker: a QR decode is one synchronous
 * call per frame.
 */
export function startQrScan(
  video: HTMLVideoElement,
  onDecode: (text: string) => boolean,
): () => void {
  let stream: MediaStream | undefined;
  let frame = 0;
  let stopped = false;

  function stop(): void {
    stopped = true;
    cancelAnimationFrame(frame);
    for (const track of stream?.getTracks() ?? []) track.stop();
  }

  if (!navigator.mediaDevices?.getUserMedia) return stop;

  const canvas = document.createElement("canvas");
  // A context that throws instead of returning null (some test DOMs do this) degrades the same as no context at all.
  let context: CanvasRenderingContext2D | null;
  try {
    context = canvas.getContext("2d");
  } catch {
    context = null;
  }

  function tick(): void {
    if (stopped) return;
    if (context && video.readyState >= video.HAVE_ENOUGH_DATA) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const result = jsQR(image.data, image.width, image.height);
      if (result && onDecode(result.data)) {
        return;
      }
    }
    frame = requestAnimationFrame(tick);
  }

  navigator.mediaDevices
    .getUserMedia({ video: { facingMode: "environment" } })
    .then((media) => {
      if (stopped) {
        for (const track of media.getTracks()) track.stop();
        return undefined;
      }
      stream = media;
      video.srcObject = media;
      return video.play();
    })
    .then(() => {
      if (!stopped) tick();
    })
    // Permission denied or no camera: the screen simply keeps waiting, nothing more to try here.
    .catch(() => {});

  return stop;
}
