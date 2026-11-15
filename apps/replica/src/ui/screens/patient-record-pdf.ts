import { jsPDF } from "jspdf";
import type { PatientRecordDocument, RecordBlock, RecordField } from "./patient-record-document.js";

/** A4 in millimetres, with the margins a clinical document is filed with. */
const PAGE = { top: 18, bottom: 18, left: 16, right: 16 } as const;
const COLUMN_GAP = 6;
const ROW_GAP = 1.8;
const RULE_GAP = 1.4;
const UNDER_HEADING = 1.5;

/** Greys, not the app's purple: these pages are read on paper as often as on glass. */
const INK = { text: 30, muted: 105, faint: 145, rule: 210 } as const;

type Style = { readonly size: number; readonly bold?: boolean; readonly ink: number };

const LABEL: Style = { size: 7.5, ink: INK.faint };
const VALUE: Style = { size: 9, ink: INK.text };
const NOTE: Style = { size: 9, ink: INK.muted };
const FOOTER: Style = { size: 7.5, ink: INK.faint };

/** By depth: a form section, one session, a group inside it, one entry. */
const HEADINGS: readonly Style[] = [
  { size: 10.5, bold: true, ink: INK.text },
  { size: 9.5, bold: true, ink: INK.text },
  { size: 9, bold: true, ink: INK.muted },
  { size: 9, ink: INK.text },
];

const HEADING_GAP: readonly number[] = [6, 5, 3.5, 2.5];

/** Font sizes are in points, the page is in millimetres. */
function mm(points: number): number {
  return points * 0.3528;
}

/** A label over its value: the smallest thing a heading can be followed by. */
const FIELD_ROW = mm(LABEL.size) * 1.32 + mm(VALUE.size) * 1.36;

function at<T>(list: readonly T[], index: number): T {
  // Depth can exceed the table; the innermost style then applies all the way down.
  const value = list[Math.min(index, list.length - 1)];
  if (value === undefined) throw new Error("expected a style for every depth");
  return value;
}

/**
 * The record as a PDF, drawn from the same document the screen renders. Streams
 * are left uncompressed, so the text of a generated file can be read back.
 */
export function patientRecordPdf(record: PatientRecordDocument): jsPDF {
  const pdf = new jsPDF({ unit: "mm", format: "a4", putOnlyUsedFonts: true });
  pdf.setProperties({ title: `${record.title} · ${record.subtitle}` });

  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const right = pageWidth - PAGE.right;
  let y = PAGE.top;

  function use(style: Style): void {
    pdf.setFont("helvetica", style.bold === true ? "bold" : "normal");
    pdf.setFontSize(style.size);
    pdf.setTextColor(style.ink);
  }

  /** Selects the style as well as wrapping, so the caller can draw straight away. */
  function wrap(text: string, style: Style, span: number): readonly string[] {
    use(style);
    return pdf.splitTextToSize(text, span) as readonly string[];
  }

  function room(needed: number): void {
    if (y + needed <= pageHeight - PAGE.bottom) return;
    pdf.addPage();
    y = PAGE.top;
  }

  /** Advances the cursor, breaking a long run of text across pages line by line. */
  function write(text: string, style: Style, x: number, span: number): void {
    const line = mm(style.size) * 1.32;
    for (const part of wrap(text, style, span)) {
      room(line);
      y += line;
      pdf.text(part, x, y);
    }
  }

  function rule(x: number): void {
    y += RULE_GAP;
    pdf.setDrawColor(INK.rule);
    pdf.setLineWidth(0.2);
    pdf.line(x, y, right, y);
  }

  /** Draws a field at a fixed spot and answers the height it took. */
  function cell(field: RecordField, x: number, top: number, span: number): number {
    const labelLine = mm(LABEL.size) * 1.32;
    const valueLine = mm(VALUE.size) * 1.36;
    let bottom = top;
    for (const part of wrap(field[0], LABEL, span)) {
      bottom += labelLine;
      pdf.text(part, x, bottom);
    }
    for (const part of wrap(field[1], VALUE, span)) {
      bottom += valueLine;
      pdf.text(part, x, bottom);
    }
    return bottom - top;
  }

  function onOneLine(field: RecordField, span: number): boolean {
    return wrap(field[0], LABEL, span).length === 1 && wrap(field[1], VALUE, span).length === 1;
  }

  function fields(list: readonly RecordField[], x: number, span: number): void {
    const half = (span - COLUMN_GAP) / 2;
    let i = 0;
    while (i < list.length) {
      const left = list[i];
      const beside = list[i + 1];
      if (left === undefined) return;
      // Two short fields share a line. Anything that wraps takes the full width,
      // where a long observation can run over a page break without being clipped.
      if (beside !== undefined && onOneLine(left, half) && onOneLine(beside, half)) {
        room(FIELD_ROW + ROW_GAP);
        const top = y;
        cell(left, x, top, half);
        cell(beside, x + half + COLUMN_GAP, top, half);
        y = top + FIELD_ROW + ROW_GAP;
        i += 2;
      } else {
        room(FIELD_ROW);
        write(left[0], LABEL, x, span);
        write(left[1], VALUE, x, span);
        y += ROW_GAP;
        i += 1;
      }
    }
  }

  function block(b: RecordBlock, depth: number): void {
    const x = PAGE.left + Math.max(0, depth - 1) * 4;
    const span = right - x;

    if (b.heading !== undefined) {
      const style = at(HEADINGS, depth);
      // A heading at the foot of a page, with everything it names overleaf, reads
      // as a mistake. A session keeps more company than that.
      const needed =
        at(HEADING_GAP, depth) +
        mm(style.size) * 1.32 +
        (depth === 0 ? RULE_GAP : 0) +
        UNDER_HEADING +
        FIELD_ROW +
        ROW_GAP;
      room(depth === 1 ? Math.max(needed, 26) : needed);
      y += at(HEADING_GAP, depth);
      write(b.heading, style, x, span);
      if (depth === 0) rule(x);
      y += UNDER_HEADING;
    }
    if (b.note !== undefined) write(b.note, NOTE, x, span);
    if (b.fields.length > 0) fields(b.fields, x, span);
    for (const nested of b.blocks) block(nested, depth + 1);
  }

  write(record.title, { size: 15, bold: true, ink: INK.text }, PAGE.left, right - PAGE.left);
  y += 1;
  write(record.subtitle, { size: 10, ink: INK.text }, PAGE.left, right - PAGE.left);
  write(record.issuedOn, { size: 8.5, ink: INK.muted }, PAGE.left, right - PAGE.left);
  rule(PAGE.left);

  for (const b of record.blocks) block(b, 0);

  y += 4;
  rule(PAGE.left);
  y += 1;
  write(record.notice, { size: 7.5, ink: INK.muted }, PAGE.left, right - PAGE.left);

  // Stamped last, when the page count is known. A loose page still names the
  // patient it belongs to and says what it is missing.
  const pages = pdf.getNumberOfPages();
  for (let page = 1; page <= pages; page += 1) {
    pdf.setPage(page);
    use(FOOTER);
    pdf.text(record.subtitle, PAGE.left, pageHeight - 10);
    const stamp = `p. ${page}/${pages}`;
    pdf.text(stamp, right - pdf.getTextWidth(stamp), pageHeight - 10);
  }

  return pdf;
}
