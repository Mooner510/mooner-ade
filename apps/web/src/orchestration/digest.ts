// The one line an orchestrator's turn shows in the orchestration mode (docs/ORCHESTRATOR.md): the first sentence of its answer as plain text.
// The orchestrator is told to start every reply with a sentence that stands on its own (local-server chat-prompt.js); this only has to find it.
const plain = (line: string) => line
  .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)+/, '')        // heading, quote and list markers
  .replace(/\[\[file:([^\]]+)\]\]/g, (_all, path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop()?.replace(/:\d+(?::\d+)?$/, '') ?? '')
  .replace(/\[\[c:([^\]]+)\]\]/g, '$1')
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')                              // links and images keep their text
  .replace(/(\*\*|__|~~|`)/g, '')
  .replace(/\s+/g, ' ').trim();

export function firstSentence(markdown: string, max = 160): string {
  let fenced = false, line = '';
  for (const raw of markdown.split('\n')) {
    if (/^\s*(```|~~~)/.test(raw)) { fenced = !fenced; continue; }
    if (fenced || /^\s*(\|.*\||[-=*_]{3,})\s*$/.test(raw)) continue;       // code, table rows and rules are never the summary
    line = plain(raw);
    if (line) break;
  }
  // A sentence ends at . ! ? (or their full-width forms) followed by a space or the end; "v1.2" and "a.b" do not end one.
  const end = /[.!?。！？](?=\s|$)/.exec(line);
  const sentence = end ? line.slice(0, end.index + 1) : line;
  return sentence.length > max ? `${sentence.slice(0, max - 1).trimEnd()}…` : sentence;
}

/** A left-to-right mark: a path that is cut on the left (`direction: rtl`) keeps its first `/` in front. */
export const LTR = '\u200e';
