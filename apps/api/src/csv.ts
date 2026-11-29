/**
 * Minimal RFC 4180 CSV parser. Handles quoted fields, embedded commas, doubled quotes,
 * embedded newlines and CRLF. Returns null when a quoted field is never closed or a
 * quote appears inside an unquoted field. Blank lines are skipped.
 */
export function parseCsv(text: string): string[][] | null {
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let fieldStarted = false;
  let afterQuote = false;
  const endField = () => {
    row.push(field);
    field = "";
    fieldStarted = false;
    afterQuote = false;
  };
  const endRow = () => {
    endField();
    if (!(row.length === 1 && row[0] === "")) rows.push(row);
    row = [];
  };
  for (let i = 0; i < input.length; i += 1) {
    const char = input[i]!;
    if (quoted) {
      if (char === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
          afterQuote = true;
        }
      } else field += char;
      continue;
    }
    if (char === '"') {
      if (fieldStarted || afterQuote) return null;
      quoted = true;
      fieldStarted = true;
    } else if (char === ",") endField();
    else if (char === "\n") endRow();
    else if (char === "\r") {
      if (input[i + 1] === "\n") i += 1;
      endRow();
    } else {
      if (afterQuote) return null;
      field += char;
      fieldStarted = true;
    }
  }
  if (quoted) return null;
  if (fieldStarted || field || row.length) endRow();
  return rows;
}
