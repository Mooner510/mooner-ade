export type Language = { id: string; aliases?: string[]; extensions?: string[]; filenames?: string[]; mimetypes?: string[] };
const FENCE_ALIASES: Record<string, string> = { bash: 'shell', zsh: 'shell', console: 'shell', shellscript: 'shell', pwsh: 'powershell', ps: 'powershell', jsonc: 'json', yml: 'yaml' };
// The language of a fence tag ("ts", "bash") or a file name ("src/a.ts"), or null.
export function languageOf(languages: Language[], hint: string) {
  const raw = hint.trim().toLowerCase(), name = FENCE_ALIASES[raw] ?? raw, file = name.split(/[\\/]/).pop() ?? name, dot = file.lastIndexOf('.');
  const ext = dot > 0 ? file.slice(dot) : dot < 0 ? `.${file}` : ''; // a bare fence tag ("py", "rs") is also tried as an extension
  return languages.find(lang => lang.id === name || lang.aliases?.some(alias => alias.toLowerCase() === name)
    || (ext && lang.extensions?.includes(ext)) || lang.filenames?.some(known => known.toLowerCase() === file))?.id ?? null;
}
