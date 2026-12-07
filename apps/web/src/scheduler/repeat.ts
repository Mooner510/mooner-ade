// Repeat detection for the repeat card (docs/SCHEDULER.md "반복 감지"): which commands a chat ran again and again, by the AI agent (Bash) or by the
// user (`!command`), that could be a scheduler Command. ADE counts and the user decides with one click, so nothing is saved that nobody asked for.
import type { Item } from '../chat-model';

export const REPEAT_AT = 3;
// Commands that only look at things, move files around or are too small to be worth a button: never asked about.
const TRIVIAL = new Set(['cat', 'ls', 'll', 'echo', 'printf', 'grep', 'egrep', 'rg', 'find', 'fd', 'od', 'xxd', 'hexdump', 'head', 'tail', 'less', 'more', 'sed', 'awk', 'wc', 'sort', 'uniq',
  'cut', 'tr', 'tee', 'xargs', 'diff', 'cmp', 'mkdir', 'cp', 'mv', 'rm', 'rmdir', 'touch', 'ln', 'chmod', 'chown', 'cd', 'pushd', 'popd', 'pwd', 'export', 'unset', 'set', 'source', '.', 'which',
  'type', 'command', 'true', 'false', 'sleep', 'test', '[', 'stat', 'file', 'date', 'env', 'printenv', 'whoami', 'id', 'ps', 'kill', 'pkill', 'lsof', 'open', 'code', 'clear', 'history', 'jq',
  'base64', 'shasum', 'md5', 'du', 'df', 'tree', 'basename', 'dirname', 'realpath', 'readlink', 'exit', 'wait', 'read']);
// What changes things outside the project, reaches the network or installs: never offered as a one-click Command.
const OUTSIDE = new Set(['git', 'gh', 'ssh', 'scp', 'rsync', 'curl', 'wget', 'sudo', 'brew', 'apt', 'apt-get', 'yum', 'dnf', 'pip', 'pip3', 'pipx', 'gem', 'cargo-install', 'docker', 'kubectl',
  'helm', 'terraform', 'aws', 'gcloud', 'az', 'firebase', 'vercel', 'netlify', 'fly', 'heroku', 'npx', 'pnpx', 'bunx', 'dlx']);
const OUTSIDE_WORDS = /\b(install|add|remove|uninstall|publish|deploy|release|push|login|logout|upgrade|update|link|unlink)\b/i;
const SECRET = /(token|secret|passw|api[_-]?key|bearer|credential|private[_-]?key)/i;

// A command line split where one command ends (&&, ||, ;, |, a new line), outside quotes.
export function splitCommand(line: string): string[] {
  const out: string[] = [];
  let current = '', quote = '';
  for (let at = 0; at < line.length; at++) {
    const char = line[at];
    if (quote) { current += char; if (char === quote) quote = ''; else if (char === '\\' && quote === '"') current += line[++at] ?? ''; continue; }
    if (char === '"' || char === "'") { quote = char; current += char; continue; }
    if (char === '\\' && line[at + 1] === '\n') { at++; current += ' '; continue; }
    const two = line.slice(at, at + 2);
    if (two === '&&' || two === '||') { out.push(current); current = ''; at++; continue; }
    if (char === ';' || char === '|' || char === '\n') { out.push(current); current = ''; continue; }
    current += char;
  }
  out.push(current);
  return out.map(part => part.trim()).filter(Boolean);
}

// One command as it would be saved: redirections and a trailing `&` gone, spacing made one. '' when it is not worth asking about.
export function repeatable(part: string): string {
  const words = part.replace(/\s+\d?>>?\s*&?\S+/g, ' ').replace(/\s+<\s*\S+/g, ' ').replace(/\s*&\s*$/, '').trim().replace(/\s+/g, ' ');
  if (!words || SECRET.test(words)) return '';
  const tokens = words.split(' ');
  // VAR=value in front is the command's environment, not the command.
  const first = tokens.find(token => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) ?? '';
  if (!first || TRIVIAL.has(first) || OUTSIDE.has(first) || first.startsWith('$') || first.startsWith('(') || first.startsWith('{')) return '';
  // A package manager's own actions (install, add, publish…) change things outside the project; its scripts (run build, test) are what repeats.
  if (/^(npm|pnpm|yarn|bun|cargo|go|poetry|uv|mvn|gradle|\.\/gradlew|dotnet|composer|mix|swift)$/.test(first) && OUTSIDE_WORDS.test(tokens[tokens.indexOf(first) + 1] ?? '')) return '';
  if (/\brm\s+-\w*r/.test(words)) return '';
  return words;
}

export type Repeat = { command: string; count: number; cwd: string };
// The commands of `items` run at least REPEAT_AT times, most-run first. A call counts each of its commands once; a `cd dir` before one is kept with it.
export function repeatedCommands(items: Item[], at = REPEAT_AT): Repeat[] {
  const counts = new Map<string, Repeat>();
  const count = (line: string, cwd: string) => {
    const seen = new Set<string>();
    let dir = '';
    for (const part of splitCommand(line)) {
      const cd = /^cd\s+(\S+)$/.exec(part);
      if (cd) { dir = cd[1]; continue; }
      const command = repeatable(part);
      if (!command) continue;
      const key = dir && !dir.startsWith('/') && !dir.startsWith('~') ? `cd ${dir} && ${command}` : command;
      if (dir.startsWith('/') || dir.startsWith('~')) continue; // somewhere else than the chat's folder
      if (seen.has(key)) continue;
      seen.add(key);
      const found = counts.get(key);
      counts.set(key, { command: key, count: (found?.count ?? 0) + 1, cwd: found?.cwd || cwd });
    }
  };
  for (const item of items) {
    if (item.kind === 'shell' && item.command) count(item.command, item.cwd);
    else if (item.kind === 'assistant' && !item.sub) for (const block of item.blocks) if (block.type === 'tool_use' && block.name === 'Bash' && typeof block.input?.command === 'string') count(block.input.command, '');
  }
  return [...counts.values()].filter(item => item.count >= at).sort((a, b) => b.count - a.count);
}

// A short name for the Command: the script or program and what it runs ("check.sh", "pnpm test", "make build").
export function repeatName(command: string): string {
  const words = command.replace(/^cd \S+ && /, '').split(' ').filter(word => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word));
  const program = (words[0] ?? '').split('/').at(-1) ?? '';
  const rest = words.slice(1).filter(word => !word.startsWith('-')).slice(0, /^(npm|pnpm|yarn|bun)$/.test(program) && words[1] === 'run' ? 2 : 1);
  return [program, ...rest].join(' ').slice(0, 60) || command.slice(0, 60);
}
