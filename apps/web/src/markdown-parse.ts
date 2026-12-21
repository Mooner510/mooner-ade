// The pure half of the chat's Markdown: text -> block nodes, plus the cuts the streaming renderer makes. No React, so tests load it directly.
export type Node =
  | { t: 'p'; text: string } | { t: 'h'; level: number; text: string } | { t: 'code'; lang: string; code: string; open?: true } | { t: 'quote'; text: string } | { t: 'hr' } | { t: 'img'; alt: string; src: string }
  | { t: 'list'; ordered: boolean; items: ListItem[] } | { t: 'table'; head: string[]; rows: string[][] };
// `task`: a GitHub task item ("- [ ] a", "- [x] b"), drawn as a box instead of a bullet; `text` is without the box.
type ListItem = { text: string; depth: number; num?: number; task?: 'open' | 'done'; blocks?: Node[] };
// `\|` is a pipe inside a cell (docs write it inside `code`), not a column cut.
const cells = (line: string) => line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map(cell => cell.trim().replace(/\\\|/g, '|'));
// A table's `|---|---|` row. A single `-` per column is fine (GFM) as long as a pipe is there; without one it takes two dashes, so a lone `-` is not one.
const SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const isSeparator = (line: string | undefined) => !!line && SEPARATOR.test(line) && (line.includes('|') || /-{2,}/.test(line));

// The code fence opening at lines[start], up to its closing line (the returned index; lines.length when it never closed).
// An indented fence (inside a list item) loses that indent from each code line, so the code reads as written.
function fenced(lines: string[], start: number): [Node, number] {
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- only a number (indent length) is interpolated
  const [, indent, mark, lang] = /^(\s*)(```+|~~~+)\s*([\w+-]*)/.exec(lines[start])!, strip = new RegExp(`^ {0,${indent.length}}`), code: string[] = [];
  let i = start + 1;
  for (; i < lines.length && !lines[i].trimStart().startsWith(mark); i++) code.push(lines[i].replace(strip, ''));
  // `open` only when the closing fence never arrived (still streaming, or cut off): an interactive block must not run half-written code.
  return [{ t: 'code', lang, code: code.join('\n'), ...(i >= lines.length && { open: true as const }) }, i];
}

// Vertical cell merging for a table's body. GFM has no spans, but models write a group's label once and leave the rows below blank (or `^^`, the
// MultiMarkdown mark), so a blank cell in the FIRST column and a `^^` cell in any column both continue the cell above. Other blank cells stay blank:
// a column of optional values ("위치") must not swallow the value above it.
// Returns, per body cell, its rowSpan: 0 = covered by the cell above (not rendered), 1 = plain, n > 1 = the cell that owns n rows.
export const MERGE_UP = '^^';
export function tableSpans(rows: string[][], columns: number): number[][] {
  const spans = rows.map(() => new Array<number>(columns).fill(1)), owner = new Array<number>(columns).fill(-1);
  rows.forEach((row, r) => {
    for (let c = 0; c < columns; c++) {
      const text = row[c] ?? '', continues = owner[c] >= 0 && (text === MERGE_UP || (c === 0 && text === ''));
      if (continues) { spans[owner[c]][c]++; spans[r][c] = 0; } else owner[c] = r;
    }
  });
  return spans;
}

const IMAGE = /!\[(?<alt>[^\]\n]*)\]\((?<src>[^)\s]+)(?:\s+"[^"\n]*")?\)/;
const BLOCK_IMAGE = new RegExp(String.raw`^\s*${IMAGE.source}\s*$`);

export function markdownImageSource(value: string): string {
  const src = value.replace(/^file:\/\/(?=\/)/i, '');
  try { return decodeURI(src); } catch { return src; }
}

const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', hellip: '…', mdash: '—', ndash: '–', copy: '©' };
export const decodeEntities = (text: string) => text.replace(/&(?:#(\d{1,6})|#x([\da-f]{1,5})|([a-z]{2,6}));/gi, (all, dec, hex, name) => {
  if (name) return ENTITIES[name.toLowerCase()] ?? all;
  const code = dec ? Number(dec) : Number.parseInt(hex, 16);
  return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : all;
});
const IMG_SRC = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i, IMG_ALT = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i;
const htmlAttr = (pattern: RegExp, tag: string) => pattern.exec(tag)?.slice(1).find(Boolean);
// A README's HTML (a centred logo, a <details> fold, a badge row): the text and pictures it holds are kept, the markup is dropped. `null`: not HTML at all.
const BLOCK_HTML = /^\s*<\/?(?:div|p|details|center|section|span|table|thead|tbody|tr|td|th|a|picture|source|img|br|hr|summary|h[1-6]|ul|ol|li|b|strong|i|em|sup|sub|small|kbd|code)\b[^>]*>/i;
function htmlLine(line: string): Node[] | null {
  if (!BLOCK_HTML.test(line)) return null;
  if (/^\s*<hr\b[^>]*>\s*$/i.test(line)) return [{ t: 'hr' }];
  const heading = /^\s*<h([1-6])\b[^>]*>(.*?)<\/h\1>\s*$/i.exec(line);
  if (heading) return [{ t: 'h', level: Number(heading[1]), text: decodeEntities(heading[2].replace(/<[^>]+>/g, '').trim()) }];
  const summary = /^\s*<summary\b[^>]*>(.*?)<\/summary>\s*$/i.exec(line);
  if (summary) return [{ t: 'p', text: `**${decodeEntities(summary[1].replace(/<[^>]+>/g, '').trim())}**` }];
  const out: Node[] = [];
  for (const img of line.matchAll(/<img\b[^>]*>/gi)) {
    const src = htmlAttr(IMG_SRC, img[0]);
    if (src) out.push({ t: 'img', alt: decodeEntities(htmlAttr(IMG_ALT, img[0]) ?? ''), src: markdownImageSource(src) });
  }
  const text = decodeEntities(line.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')).trim();
  if (text) out.push({ t: 'p', text });
  return out;
}

// What a README does that a chat reply does not, resolved before the blocks are read: `---` front matter, <!-- comments -->, and `[text][ref]` links with their `[ref]: url` lines.
function documentSource(text: string): string {
  let body = text.replace(/<!--[\s\S]*?-->/g, '');
  const defs = new Map<string, string>(), kept: string[] = [];
  let fence: string | null = null;
  for (const line of body.split('\n')) {
    fence = fenceAfter(line, fence);
    const def = !fence && /^ {0,3}\[([^\]\n]+)\]:\s*<?(\S+?)>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/.exec(line);
    if (def) defs.set(def[1].toLowerCase(), def[2]); else kept.push(line);
  }
  if (!defs.size) return body;
  fence = null;
  body = kept.map(line => {
    const was = fence; fence = fenceAfter(line, fence);
    if (was || fence) return line;
    return line.replace(/(?<!\\|!)\[((?:[^\[\]\n]|\[[^\]\n]*\])+)\](?:\[([^\]\n]*)\])?(?![(:])/g, (all, label: string, ref?: string) => {
      const url = defs.get((ref || label).toLowerCase());
      return url ? `[${label}](${url})` : all;
    });
  }).join('\n');
  return body;
}

// `doc`: the text of a file shown as a document (the editor's preview), where the HTML, setext headings and indented code of a README are read. A chat reply is not.
export function parse(source: string, doc = false): Node[] {
  let text = source.replace(/\r\n?/g, '\n');
  const nodes: Node[] = [];
  if (doc) {
    const front = /^---[ \t]*\n([\s\S]*?\n)?(?:---|\.\.\.)[ \t]*(?:\n|$)/.exec(text);
    if (front && /^[\w-]+\s*:/m.test(front[1] ?? '')) { nodes.push({ t: 'code', lang: 'yaml', code: (front[1] ?? '').replace(/\n$/, '') }); text = text.slice(front[0].length); }
    text = documentSource(text);
  }
  const lines = text.split('\n');
  let paragraph: string[] = [];
  // A single newline inside a paragraph is kept as a line break: models write it as one, and a streamed line then never reflows into the one above.
  const flush = () => { if (paragraph.length) nodes.push({ t: 'p', text: paragraph.join('\n') }); paragraph = []; };
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    const fence = /^\s*(```+|~~~+)\s*([\w+-]*)/.exec(line);
    if (fence) { flush(); const [node, end] = fenced(lines, i); nodes.push(node); i = end; continue; }
    if (!line.trim()) { flush(); continue; }
    if (doc) {
      // 4 spaces (or a tab) after a blank line is a code block.
      if (!paragraph.length && /^(?: {4}|\t)\S/.test(line)) {
        const code = [line.replace(/^(?: {4}|\t)/, '')];
        while (i + 1 < lines.length && (/^(?: {4}|\t)/.test(lines[i + 1]) || (!lines[i + 1].trim() && /^(?: {4}|\t)\S/.test(lines[i + 2] ?? '')))) code.push(lines[++i].replace(/^(?: {4}|\t)/, ''));
        nodes.push({ t: 'code', lang: '', code: code.join('\n') }); continue;
      }
      // "Title\n=====" and "Title\n-----".
      const setext = paragraph.length && /^\s{0,3}(=+|-+)\s*$/.exec(line);
      if (setext) { const text = paragraph.join(' '); paragraph = []; nodes.push({ t: 'h', level: setext[1][0] === '=' ? 1 : 2, text }); continue; }
      const html = htmlLine(line);
      if (html) { flush(); nodes.push(...html); continue; }
    }
    const heading = /^ {0,3}(#{1,6})\s+(.*)$/.exec(line);
    if (heading) { flush(); nodes.push({ t: 'h', level: heading[1].length, text: heading[2].replace(/\s+#+\s*$/, '') }); continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); nodes.push({ t: 'hr' }); continue; }
    // `![alt](path)` alone on its line is what agents write for a picture; it takes the same route as an ade-media block. file:// and %20 are what they paste from a shell.
    const image = BLOCK_IMAGE.exec(line);
    if (image?.groups) {
      flush(); nodes.push({ t: 'img', alt: image.groups.alt, src: markdownImageSource(image.groups.src) }); continue;
    }
    if (/^ {0,3}>/.test(line)) {
      flush(); const quote = [line.replace(/^ {0,3}>\s?/, '')];
      while (i + 1 < lines.length && /^ {0,3}>/.test(lines[i + 1])) quote.push(lines[++i].replace(/^ {0,3}>\s?/, ''));
      nodes.push({ t: 'quote', text: quote.join('\n') }); continue;
    }
    if (line.includes('|') && isSeparator(lines[i + 1])) {
      flush(); const head = cells(line), rows: string[][] = []; i++;
      while (i + 1 < lines.length && lines[i + 1].includes('|') && lines[i + 1].trim()) rows.push(cells(lines[++i]));
      nodes.push({ t: 'table', head, rows }); continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      // Each item keeps the number it was written with ("5.", "11."): a list cut by a paragraph would restart at 1, and a gap ("9." "11.") would be renumbered.
      // `depth` counts the indents deeper than the first item's, whatever their width (2 or 4 spaces, a tab).
      const widths: number[] = [];
      const depthOf = (indent: number) => {
        while (widths.length && widths[widths.length - 1] > indent) widths.pop();
        if (!widths.length || widths[widths.length - 1] < indent) widths.push(indent);
        return Math.min(3, widths.length - 1);
      };
      const make = (m: RegExpExecArray): ListItem => {
        const box = /^\[([ xX])\]\s+(\S.*)$/.exec(m[3]);
        return { text: box ? box[2] : m[3], depth: depthOf(m[1].replace(/\t/g, '    ').length), num: /\d/.test(m[2]) ? Number.parseInt(m[2], 10) : undefined, ...(box && { task: box[1] === ' ' ? 'open' as const : 'done' as const }) };
      };
      flush(); const ordered = /\d/.test(item[2]), items = [make(item)], firstIndent = item[1].length;
      while (true) {
        // A document's list may have blank lines between its items and inside one: the next line that has text decides.
        let j = i + 1;
        if (doc) while (j < lines.length && !lines[j].trim()) j++;
        if (j >= lines.length) break;
        const gap = j > i + 1, text = lines[j], next = ITEM.exec(text);
        const last = items[items.length - 1], tail = last.blocks?.[last.blocks.length - 1];
        // A bullet after a numbered item (or the other way round) at the list's own level starts another list.
        if (next) { if (next[1].length <= firstIndent && /\d/.test(next[2]) !== ordered) break; items.push(make(next)); i = j; }
        // A fence indented under an item ("- Create a.ts:\n  ```ts") is that item's code block, not text glued onto its line.
        else if (/^\s{2,}(```|~~~)/.test(text)) { const [node, end] = fenced(lines, j); (last.blocks ??= []).push(node); i = end; }
        // A table indented under an item belongs to that item, like its code block.
        else if (/^\s{2,}\S/.test(text) && text.includes('|') && isSeparator(lines[j + 1])) {
          const head = cells(text), rows: string[][] = []; i = j + 1;
          while (i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1]) && lines[i + 1].includes('|')) rows.push(cells(lines[++i]));
          (last.blocks ??= []).push({ t: 'table', head, rows });
        }
        // A paragraph after a blank line, indented under the item, is part of it.
        else if (gap && /^\s{2,}\S/.test(text)) {
          const para = [text.trim()]; i = j;
          while (i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1]) && !ITEM.test(lines[i + 1]) && !/^\s*(```|~~~)/.test(lines[i + 1])) para.push(lines[++i].trim());
          (last.blocks ??= []).push({ t: 'p', text: para.join('\n') });
        }
        // A continuation line joins the item's text, or, once the item has a code block, a paragraph after that block.
        else if (/^\s{2,}\S/.test(text)) {
          const cont = lines[++i].trim();
          if (!last.blocks) last.text += ` ${cont}`; else if (tail?.t === 'p') tail.text += `\n${cont}`; else last.blocks.push({ t: 'p', text: cont });
        }
        else break;
      }
      nodes.push({ t: 'list', ordered, items }); continue;
    }
    paragraph.push(line.trim());
  }
  flush();
  return nodes;
}

function fenceAfter(line: string, fence: string | null): string | null {
  const mark = /^\s*(\x60{3,}|~~~+)/.exec(line)?.[1];
  return mark && (!fence || mark.startsWith(fence)) ? (fence ? null : mark) : fence;
}

// Where a streaming text can be cut so the part before it never changes shape again: the last blank line outside a code fence.
export function stableSplit(text: string): [string, string] {
  let fence: string | null = null, cut = -1, at = 0;
  for (const line of text.split('\n')) {
    fence = fenceAfter(line, fence);
    if (!fence && !line.trim() && at > 0) cut = at;
    at += line.length + 1;
  }
  return cut < 0 ? ['', text] : [text.slice(0, cut - 1), text.slice(cut + 1)];
}
// While text streams, a line still being typed that is only a block marker so far ("1", "-", "#", "**") or a table/fence line would render as a
// paragraph and jump to its real shape a moment later; it is held back until it can no longer change shape. So is a table head still waiting for its |---| row.
const PENDING_LINE = /^\s*(?:(?:#{1,6}|[-*+]|\d+[.)]?|>|[-*_]{2,}|`{1,2}|~{1,2})\s*$|\||```|~~~)/;
// Consume route segments like [id] and [[...slug]] as units before looking for the chip's closing brackets.
const PATH_BRACKETS = String.raw`\[\[[^\[\]\n]+\]\]|\[[^\[\]\n]+\]`;
const FILE_PATH_PART = String.raw`(?:${PATH_BRACKETS}|(?!${PATH_BRACKETS})[^\]\n]|\](?!\]))`;
const PENDING_FILE = new RegExp(String.raw`\[\[(?:f(?:i(?:l(?:e(?::${FILE_PATH_PART}*)?)?)?)?)?\]?$`);
const COLOR_VALUE_PART = String.raw`(?:[^\[\]\x60\r\n]|\](?!\]))`;
const PENDING_COLOR = new RegExp(String.raw`\[\[c(?::${COLOR_VALUE_PART}*)?\]?$`);
export function holdBack(tail: string): string {
  const all = tail.split('\n');
  if (all.length && PENDING_LINE.test(all[all.length - 1])) all.pop();
  else {
    const index = all.length - 1, line = all[index];
    const pending = PENDING_FILE.exec(line) ?? PENDING_COLOR.exec(line);
    // Pending chips wait for their closing brackets, except in literal code.
    if (pending && !all.reduce<string | null>((fence, text) => fenceAfter(text, fence), null)) {
      const before = line.slice(0, pending.index);
      if ((before.match(/\x60/g)?.length ?? 0) % 2 === 0) all[index] = before;
    }
  }
  let last = all.length - 1; while (last >= 0 && !all[last].trim()) last -= 1;
  if (last >= 0 && /^\s*\|/.test(all[last]) && !all.some(line => /^\s*\|?\s*:?-{2,}:?\s*\|/.test(line))) all.splice(last, 1);
  return all.join('\n');
}

// Inline spans, one capture group each: code, **bold**, __bold__, *italic*, _italic_, [label](url), bare URL, [[file:path:line]] (file-ref.ts). Like CommonMark, `__` and `_` only open and close
// at a word edge, so identifiers such as `mcp__server__tool` or `snake_case_name` stay plain text.
const INLINE_TEXT = /(``(?:(?!``)[^\n])+``|`[^`\n]+`)|(\*{2,3}(?:[^*\n]|\*(?!\*))+\*{2,3})|(\b__[^_\n]+__\b)|(\*[^*\s][^*\n]*\*)|(\b_[^_\s][^_\n]*_\b)|(\[(?:[^\[\]\n]|\[[^\]\n]*\])+\]\([^)\s]+(?:\s+"[^"\n]*")?\))|(https?:\/\/[^\s<>)]+)/;
export const INLINE = new RegExp(String.raw`${INLINE_TEXT.source}|(\[\[file:${FILE_PATH_PART}+\]\])|\[\[c:(${COLOR_VALUE_PART}+)\]\]|(?<del>~~[^~\n]+~~)`, 'g');

// A document adds to that: a backslash escape (`\*`, `\|`), an <autolink>, and <kbd>/<code>. Spans are tried left to right, so an escape wins over the span it would have opened.
const DOC_EXTRA = String.raw`|(?<esc>\\[\\\x60*_{}\[\]()#+.!|<>~-])|(?<auto><https?:\/\/[^>\s]+>)|<(?<htn>kbd|code)>(?<htx>[^<\n]*)<\/\k<htn>>`;
export const DOC_INLINE = new RegExp(`${INLINE.source}${DOC_EXTRA}|${IMAGE.source}`, 'g');

export const TABLE_INLINE = new RegExp(`${INLINE.source}|${IMAGE.source}`, 'g');
