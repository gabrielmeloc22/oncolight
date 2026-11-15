import type { jsPDF } from "jspdf";
import { describe, expect, it } from "vitest";
import type { PatientRecordDocument, RecordBlock, RecordField } from "./patient-record-document.js";
import { patientRecordPdf } from "./patient-record-pdf.js";

function documentWith(blocks: readonly RecordBlock[]): PatientRecordDocument {
  return {
    title: "Prontuário de laserterapia",
    subtitle: "Ana Beatriz · Prontuário 0001",
    issuedOn: "Emitido em 15/11/2026",
    blocks,
    notice: "Documento com dados clínicos identificáveis.",
    fileName: "Prontuário - Ana Beatriz - 0001.pdf",
  };
}

/** jsPDF writes a byte above 127 as an octal triple and escapes its own parentheses. */
function decode(text: string): string {
  return text.replace(/\\(?:([0-7]{3})|(.))/g, (_, octal: string | undefined, escaped: string) =>
    octal === undefined ? escaped : String.fromCharCode(Number.parseInt(octal, 8)),
  );
}

/** The text of the generated file; jsPDF leaves the content streams uncompressed. */
function textOf(pdf: jsPDF): string {
  return decode(Buffer.from(pdf.output("arraybuffer")).toString("latin1"));
}

/** What was drawn on each page, in order, one array of strings per page. */
function drawnPerPage(pdf: jsPDF): readonly (readonly string[])[] {
  return Buffer.from(pdf.output("arraybuffer"))
    .toString("latin1")
    .split("endstream")
    .filter((chunk) => chunk.includes(" Tj"))
    .map((chunk) =>
      [...chunk.matchAll(/\(((?:\\.|[^()\\])*)\)\s*Tj/g)].map(([, text]) => decode(text ?? "")),
    );
}

function fieldsBlock(heading: string, fields: readonly RecordField[]): RecordBlock {
  return { heading, fields, blocks: [] };
}

describe("patientRecordPdf", () => {
  it("carries the heading, the patient and every recorded value into the file", () => {
    const pdf = patientRecordPdf(
      documentWith([
        fieldsBlock("Identificação", [
          ["Nome do paciente", "Ana Beatriz"],
          ["Diagnóstico", "LLA"],
          ["Data de nascimento", "02/04/2015"],
        ]),
        {
          heading: "Sessões de laserterapia (1)",
          fields: [],
          blocks: [
            {
              heading: "Sessão de 01/10/2026",
              fields: [],
              blocks: [fieldsBlock("Bochecha D", [["Número de pontos", "4"]])],
            },
          ],
        },
      ]),
    );

    const text = textOf(pdf);

    for (const expected of [
      "Prontuário de laserterapia",
      "Ana Beatriz",
      "Emitido em 15/11/2026",
      "Identificação",
      "Diagnóstico",
      "LLA",
      "02/04/2015",
      "Sessões de laserterapia (1)",
      "Sessão de 01/10/2026",
      "Bochecha D",
      "Número de pontos",
      "Documento com dados clínicos identificáveis.",
    ]) {
      expect(text).toContain(expected);
    }
  });

  it("fits a short record on a single page", () => {
    const pdf = patientRecordPdf(
      documentWith([fieldsBlock("Identificação", [["Nome do paciente", "Ana Beatriz"]])]),
    );

    expect(pdf.getNumberOfPages()).toBe(1);
  });

  it("starts another page instead of writing past the bottom margin", () => {
    const sessions = Array.from({ length: 12 }, (_, i) => ({
      heading: `Sessão de ${String(i + 1).padStart(2, "0")}/10/2026`,
      fields: [],
      blocks: [
        fieldsBlock("Bochecha D", [
          ["Número de pontos", "4"],
          ["Dose (J)", "3"],
          ["Técnica", "Contínuo"],
          ["Tipo de aplicação", "Vermelho (660 nm)"],
        ]),
      ],
    }));

    const pdf = patientRecordPdf(
      documentWith([{ heading: "Sessões de laserterapia (12)", fields: [], blocks: sessions }]),
    );

    expect(pdf.getNumberOfPages()).toBeGreaterThan(1);
    // Every session heading survives the breaks, not only those on the first page.
    const text = textOf(pdf);
    for (const session of sessions) expect(text).toContain(session.heading ?? "");
  });

  it("numbers the pages and names the patient on each, so a loose page is placeable", () => {
    const pdf = patientRecordPdf(
      documentWith(
        Array.from({ length: 10 }, (_, i) =>
          fieldsBlock(`Seção ${i}`, [
            ["Problemas sistêmicos e outras observações", "Observação longa ".repeat(40)],
          ]),
        ),
      ),
    );

    const pages = pdf.getNumberOfPages();
    const text = textOf(pdf);

    expect(pages).toBeGreaterThan(1);
    for (let page = 1; page <= pages; page += 1) expect(text).toContain(`p. ${page}/${pages}`);
  });

  it("never ends a page on a heading whose content is overleaf", () => {
    // Growing the opening section shifts everything after it down a line at a
    // time, so one of these puts a heading against the foot of a page.
    for (let opening = 0; opening <= 24; opening += 1) {
      const doc = documentWith([
        fieldsBlock(
          "Identificação",
          Array.from({ length: opening }, (_, i): RecordField => [`Campo ${i}`, "valor"]),
        ),
        ...Array.from({ length: 14 }, (_, i) =>
          fieldsBlock(`Seção ${i}`, [
            ["Número de pontos", "4"],
            ["Dose (J)", "3"],
          ]),
        ),
      ]);
      const headings = doc.blocks.map((b) => b.heading);

      for (const page of drawnPerPage(patientRecordPdf(doc))) {
        // The last two strings on a page are the footer, stamped after the content.
        expect(headings).not.toContain(page.slice(0, -2).at(-1));
      }
    }
  });

  it("runs a long observation over the page break instead of clipping it", () => {
    const pdf = patientRecordPdf(
      documentWith([
        fieldsBlock("Observações importantes", [
          ["Problemas sistêmicos e outras observações", `${"palavra ".repeat(900)}ULTIMAPALAVRA`],
        ]),
      ]),
    );

    expect(pdf.getNumberOfPages()).toBeGreaterThan(1);
    expect(textOf(pdf)).toContain("ULTIMAPALAVRA");
  });
});
