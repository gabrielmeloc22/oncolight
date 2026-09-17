import { describe, expect, it } from "vitest";
import { patientFieldLabel } from "./patient-fields.js";

describe("patientFieldLabel", () => {
  it("returns PatientForm's own label", () => {
    expect(patientFieldLabel("diagnosis")).toBe("Diagnóstico");
  });

  it("falls back to the raw key rather than inventing a label", () => {
    expect(patientFieldLabel("householdIncome")).toBe("householdIncome");
  });
});
