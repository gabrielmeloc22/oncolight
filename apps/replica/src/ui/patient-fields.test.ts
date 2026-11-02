import { PATIENT_FIELDS } from "@multi-class-crdt/schema-oncolight";
import { describe, expect, it } from "vitest";
import { PATIENT_FORM_FIELDS, patientFieldLabel } from "./patient-fields.js";

/** `status` is written by its own controls, never typed into the form. */
const TYPED_FIELDS = PATIENT_FIELDS.filter((field) => field !== "status");

describe("patientFieldLabel", () => {
  it("returns PatientForm's own label", () => {
    expect(patientFieldLabel("diagnosis")).toBe("Diagnóstico");
  });

  it("falls back to the raw key rather than inventing a label", () => {
    expect(patientFieldLabel("naoExiste")).toBe("naoExiste");
  });
});

describe("the form against the schema", () => {
  it("collects every field the record can hold", () => {
    const collected = new Set(PATIENT_FORM_FIELDS.map(({ field }) => field));
    const missing = TYPED_FIELDS.filter((field) => !collected.has(field));

    // A field the schema declares but no screen writes is a field nobody can
    // ever record: the socioeconomic block and the CPOD index were both in
    // that state until they were added here.
    expect(missing).toEqual([]);
  });

  it("names every field in Portuguese, so the audit never shows a raw key", () => {
    for (const field of TYPED_FIELDS) {
      expect(patientFieldLabel(field)).not.toBe(field);
    }
  });

  it("offers no empty option list, since an empty one would render as free text", () => {
    for (const { field, options } of PATIENT_FORM_FIELDS) {
      if (options) expect(options.length, field).toBeGreaterThan(1);
    }
  });
});
