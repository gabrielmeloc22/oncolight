/**
 * A first guess at what to call this device, offered as a default the person can
 * replace. The browser will not say "iPhone 16 Pro": Apple reports every iPhone
 * as "iPhone", so the model is only available on Android, and only through
 * client hints.
 */
export function guessDeviceName(): string {
  const data = (
    navigator as Navigator & { userAgentData?: { platform?: string; mobile?: boolean } }
  ).userAgentData;
  const ua = navigator.userAgent;

  if (/iPad/.test(ua)) return "iPad";
  if (/iPhone/.test(ua)) return "iPhone";
  if (/Android/.test(ua)) {
    const model = /;\s*([^;)]+)\s*\)/.exec(ua)?.[1]?.trim();
    return model && model !== "" ? model : "Aparelho Android";
  }
  if (data?.platform) return data.platform;
  if (/Macintosh/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows";
  return "Este aparelho";
}
