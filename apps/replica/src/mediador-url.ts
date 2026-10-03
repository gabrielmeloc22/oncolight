// Single source for every caller (bootstrap, sync, admission) that must reach the same mediador.
export function mediadorBaseUrl(): string {
  return import.meta.env.VITE_MEDIADOR_URL ?? window.location.origin;
}
