/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_MEDIADOR_URL?: string;
}

/** Injected by vite.config.ts from the package's own version field. */
declare const __APP_VERSION__: string;
/** Injected by vite.config.ts as the year and month of the build, e.g. "2026.11". */
declare const __APP_BUILD__: string;
