process.env.TZ = "America/Sao_Paulo";

import { describe, expect, it } from "vitest";
import { localIsoDay } from "./local-day.js";

describe("localIsoDay", () => {
  it("reports the evening of the device's own day, not tomorrow in UTC", () => {
    // 22:30 in Brasília on the 15th is already the 16th in UTC.
    const evening = new Date("2026-10-16T01:30:00Z");

    expect(evening.toISOString().slice(0, 10)).toBe("2026-10-16");
    expect(localIsoDay(evening)).toBe("2026-10-15");
  });

  it("pads single-digit months and days", () => {
    expect(localIsoDay(new Date("2026-03-05T12:00:00Z"))).toBe("2026-03-05");
  });
});
