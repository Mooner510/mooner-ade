// A path in the text of a card or a report becomes the chat's file chip ([[file:...]], Markdown.tsx), so a click opens it. Pure text work (no React), tested in
// tests/orchestration-chip-paths.test.mjs. Three shapes are read:
//  - in backticks: a relative path (a slash, or a name with an extension) and, as well, an absolute one (`/home/a/x.html`, `C:\Users\a\x.html`);
//  - bare in a sentence: only what is surely a file (a slash and an extension, or a bare name with a document/picture extension): "Node.js" and "e.g." stay words;
//  - never inside a code fence, a link, a picture, an address or an existing [[...]] chip.
const LINE = String.raw`(?::\d+(?::\d+)?)?`;
const CODE_PATH = new RegExp(String.raw`^(?:[A-Za-z]:[\\/](?:[^\\/\s\x00-\x1f\`\]]+[\\/])*[^\\/\s\x00-\x1f\`\]]+|\/(?:[\w.@ -]+\/)*[\w.@-]+|(?:[\w.@-]+\/)+[\w.@-]*|[\w@-][\w.@-]*\.[A-Za-z][A-Za-z0-9]{0,7})${LINE}$`);
// Extensions a bare name (no folder) may carry: documents, pictures, pages. Code extensions (js, ts, py, go) are left out: "Node.js" is a word.
const NAME_EXT = 'html?|md|mdx|txt|json|ya?ml|toml|css|scss|csv|log|pdf|png|jpe?g|gif|webp|svg|mp4|webm|tsx|jsx|mjs|cjs';
const PATH_EXT = `${NAME_EXT}|[cm]?[jt]s|py|rs|go|java|kt|cs|cpp|c|h|sh|ps1|sql|xml|lock|env`;
const BARE_PATH = new RegExp(String.raw`(?<![\w/\\.:@%&=?#-])((?:[A-Za-z]:[\\/]|\.{1,2}[\\/]|/)?(?:[\w.@-]+[\\/])+[\w@-][\w.@-]*\.(?:${PATH_EXT})|[\w@-][\w@-]*(?:\.[\w@-]+)*\.(?:${NAME_EXT}))(${LINE})(?![\w\\/@-]|\.[\w])`, 'gi');
// What the bare pass leaves alone: fences, inline code (the first pass took the paths), existing chips, pictures and links, addresses.
const SKIP = /(```[\s\S]*?(?:```|$)|`[^`\n]*`|\[\[[^\]\n]*\]\]|!?\[[^\]\n]*\]\([^)\n]*\)|<[^>\n]*>|\b[a-z][a-z0-9+.-]*:\/\/\S+|\bwww\.\S+)/gi;

const chip = (path: string) => `[[file:${path}]]`;

export function chipPaths(text: string): string {
  if (!text) return text;
  const parts = text.split(SKIP);
  return parts.map((part, index) => {
    if (index % 2 === 0) return part.replace(BARE_PATH, (_whole, path: string, line: string) => chip(path + line));
    // A fence that holds nothing but paths (one per line) is a list of files: each becomes a chip.
    if (part.startsWith('```')) {
      const lines = part.replace(/^```[^\n]*\n?/, '').replace(/\n?```$/, '').split('\n').map(line => line.trim()).filter(Boolean);
      return lines.length && lines.length <= 12 && lines.every(line => CODE_PATH.test(line)) ? lines.map(chip).join('\n\n') : part;
    }
    // A backtick span: the one whole path in it, nothing else (a command or a bare word stays code).
    if (part.startsWith('`') && !part.startsWith('```') && part.length > 2 && part.endsWith('`')) {
      const inner = part.slice(1, -1);
      return CODE_PATH.test(inner) ? chip(inner) : part;
    }
    return part;
  }).join('');
}

// The project a clicked chip's path is found in, on the orchestration screen (chips.ts `useFileChips`): the runner whose chat wrote it; the runner
// whose folder holds a full path (the deepest); for a full path no runner holds (a report written to Documents, a runner since gone) any runner's
// project, since a full path is found the same from every project (the orchestrators' home cannot look at files: index.js INTERNAL_ACTIONS);
// and the home project for its own conversation's relative paths. A relative path nobody owns has no base: null, the menu then offers the path.
type ChipRunner = { projectId: string; chatId: string; root: string };
export function chipProject(target: { path: string; chatId?: string }, runners: readonly ChipRunner[], home: { projectId: string; chatId: string }): { projectId: string; chatId?: string; root?: string } | null {
  const path = target.path.replace(/\\/g, '/');
  const wrote = runners.find(item => item.chatId === target.chatId);
  if (wrote) return { projectId: wrote.projectId, chatId: wrote.chatId, root: wrote.root };
  const holds = runners.filter(item => path.startsWith(`${item.root.replace(/\\/g, '/')}/`)).sort((a, b) => b.root.length - a.root.length)[0];
  if (holds) return { projectId: holds.projectId, root: holds.root };
  const any = /^(?:[A-Za-z]:\/|\/)/.test(path) ? runners.find(item => item.projectId) : undefined;
  if (any) return { projectId: any.projectId, root: any.root };
  return home.projectId && target.chatId && target.chatId === home.chatId ? { projectId: home.projectId, chatId: home.chatId } : null;
}
