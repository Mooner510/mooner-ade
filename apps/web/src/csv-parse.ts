// Delimited text (CSV, TSV) for the file preview: RFC 4180 quoting ("" inside a quoted cell, line breaks inside quotes), CRLF or LF, no dependency.
export function parseDelimited(text: string, delimiter: string, maxRows = Infinity): { rows: string[][]; truncated: boolean } {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false, i = 0;
  if (text.charCodeAt(0) === 0xfeff) i = 1;
  const endRow = () => { row.push(cell); cell = ''; rows.push(row); row = []; };
  for (; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"' && !cell) quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
      if (rows.length >= maxRows) return { rows, truncated: i + 1 < text.length };
    } else cell += ch;
  }
  if (cell || row.length) endRow();
  return { rows, truncated: false };
}

// `.tsv` is tab separated; a `.csv` (a European export uses `;`) is told by its first line.
export function delimiterFor(path: string, text: string): string {
  if (/\.tsv$/i.test(path)) return '\t';
  const first = text.slice(0, text.search(/[\r\n]|$/));
  const count = (mark: string) => first.split(mark).length - 1;
  return count(';') > count(',') && count(';') >= count('\t') ? ';' : ',';
}
