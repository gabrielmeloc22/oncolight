import type { FieldClass, Schema } from "@multi-class-crdt/engine";

export type Status = "in_treatment" | "completed" | "deceased";

const A: FieldClass = { kind: "attribute" };

// Every field is an attribute except `status`; derived values (session count,
// mucositis grade, pain, OAG/CPOD totals, age) are projections, not fields.
export const schemaOncoLight: Schema = {
  entities: {
    patient: {
      identity: { candidateKeys: ["recordNumber"] },
      fields: {
        name: A,
        recordNumber: A,
        birthDate: A,
        treatmentStart: A,
        diagnosis: A,
        region: A,
        city: A,
        treatment: A,
        sex: A,
        maritalStatus: A,
        race: A,
        education: A,
        schoolAttendance: A,
        householdIncome: A,
        companion: A,
        kinship: A,
        contact: A,
        cpodC: A,
        cpodP: A,
        cpodO: A,
        notes: A,
        status: {
          kind: "state",
          // A recorded death is absorbing; only an explicit retraction withdraws it, visibly.
          absorbing: ["deceased"],
          reversible: ["in_treatment", "completed"],
        },
      },
    },
    session: { fields: {} },
    assessment: { fields: {} },
    application: { fields: {} },
    exam: { fields: {} },
    photo: { fields: {} },
    // Carries a patient's wrapped content key through the log; not clinical data,
    // so no clinical projection may read it.
    patientKey: { fields: {} },
    // The record that a patient's operations were erased administratively. Lives
    // in the workspace scope, so it outlives what it names.
    erasure: { fields: {} },
    // The record that a device's access was withdrawn. Workspace scope, like an
    // erasure: it has to stay readable by every other device afterwards.
    revocation: { fields: {} },
    actor: { fields: { name: A, email: A, role: A } },
    device: { fields: { name: A } },
  },
};

export const PATIENT_FIELDS = Object.keys(schemaOncoLight.entities.patient!.fields);
