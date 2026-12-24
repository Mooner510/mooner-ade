// `ADE_ARTIFACT: <path>` lines in a chat answer (docs/SCHEDULER.md "산출물"). The server says which paths are real files; only those lines leave the text,
// the files are listed under the answer instead. A line inside a code block is an example and stays.
const MARK = /^[ \t>*-]*ADE_ARTIFACT[:=][ \t]*(.+?)[ \t]*$/;
const FENCE = /^[ \t]*(`{3,}|~{3,})/;

export const hasMarks = (text: string) => text.includes('ADE_ARTIFACT');

export function dropMarks(text: string, found: ReadonlySet<string>) {
  if (!found.size || !hasMarks(text)) return text;
  let fence = '', dropped = false;
  const kept = text.split('\n').filter(line => {
    const bar = FENCE.exec(line)?.[1];
    if (bar) { if (!fence) fence = bar; else if (bar.startsWith(fence)) fence = ''; return true; }
    const value = !fence && MARK.exec(line)?.[1].replace(/^[`'"]+|[`'"]+$/g, '').trim();
    if (!value || !found.has(value)) return true;
    dropped = true;
    return false;
  });
  return dropped ? kept.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() : text;
}
// A line whose file cannot be previewed (its chat is closed, or the file is gone) still names it: as a file chip, not as the raw line.
export const marksAsFiles = (text: string) => text.split('\n').map(line => { const file = MARK.exec(line)?.[1].replace(/^[`'"]+|[`'"]+$/g, '').trim(); return file ? `[[file:${file}]]` : line; }).join('\n');
