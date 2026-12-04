// Minimal, dependency-light XLSX writer (Phase 8, Module M exports).
//
// An .xlsx file is a zip of SpreadsheetML parts. This writer builds
// real workbooks — one sheet per table, typed numeric cells for
// numbers, inline strings for text — using only `fflate` for the zip
// container (fflate is an 8 kB library already present in the tree via
// pdfkit's font stack; it is now a declared direct dependency). It
// exists because the report exports need genuine Excel files that
// Excel/LibreOffice/Sheets open natively — not CSVs renamed to .xls.

import { zipSync, strToU8 } from "fflate";

export type CellValue = string | number | null;
export interface SheetTable {
  name: string;
  columns: string[];
  rows: CellValue[][];
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// SpreadsheetML column label for a 0-based index (A, B, …, Z, AA, …).
function columnLabel(index: number): string {
  let n = index + 1;
  let label = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label;
}

// Sheet names: max 31 chars, none of []:*?/\ — and unique per workbook.
export function sanitizeSheetName(name: string, used: Set<string>): string {
  let clean = name.replace(/[[\]:*?/\\]/g, " ").trim().slice(0, 31) || "Sheet";
  let candidate = clean;
  let i = 2;
  while (used.has(candidate)) {
    const suffix = ` ${i}`;
    candidate = clean.slice(0, 31 - suffix.length) + suffix;
    i += 1;
  }
  used.add(candidate);
  return candidate;
}

function sheetXml(table: SheetTable): string {
  const lines: string[] = [];
  const headerCells = table.columns
    .map((c, i) => `<c r="${columnLabel(i)}1" t="inlineStr"><is><t>${escapeXml(c)}</t></is></c>`)
    .join("");
  lines.push(`<row r="1">${headerCells}</row>`);
  table.rows.forEach((row, rIdx) => {
    const r = rIdx + 2;
    const cells = row
      .map((value, cIdx) => {
        const ref = `${columnLabel(cIdx)}${r}`;
        if (value === null || value === undefined) return `<c r="${ref}"/>`;
        if (typeof value === "number" && Number.isFinite(value)) return `<c r="${ref}"><v>${value}</v></c>`;
        return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(String(value))}</t></is></c>`;
      })
      .join("");
    lines.push(`<row r="${r}">${cells}</row>`);
  });
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetData>${lines.join("")}</sheetData></worksheet>`
  );
}

export function buildXlsx(tables: SheetTable[]): Buffer {
  const used = new Set<string>();
  const sheets = tables.map((t) => ({ ...t, name: sanitizeSheetName(t.name, used) }));
  const contentTypes =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    sheets
      .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
      .join("") +
    `</Types>`;
  const rootRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;
  const workbook =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
    sheets.map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") +
    `</sheets></workbook>`;
  const workbookRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    sheets
      .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
      .join("") +
    `</Relationships>`;

  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(contentTypes),
    "_rels/.rels": strToU8(rootRels),
    "xl/workbook.xml": strToU8(workbook),
    "xl/_rels/workbook.xml.rels": strToU8(workbookRels),
  };
  sheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(s));
  });
  return Buffer.from(zipSync(files, { level: 6 }));
}
