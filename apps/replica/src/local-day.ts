/**
 * The device's own calendar day, not UTC. `toISOString()` would roll over at
 * 21:00 in Brasília and file an evening session under tomorrow.
 */
export function localIsoDay(d: Date = new Date()): string {
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${month}-${day}`;
}
