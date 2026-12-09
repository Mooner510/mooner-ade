// Repeat detection for the repeat card (docs/SCHEDULER.md "반복 감지"): which commands a chat ran again and again, by the AI agent (Bash) or by the
// user (`!command`), that could be a scheduler Command. ADE counts and the user decides with one click, so nothing is saved that nobody asked for.
// Only a command that is heavy (it takes a while or prints a lot) is offered: running a quick look again is no reason for a Command.
import type { ChatView, Item } from '../chat-model';

export const REPEAT_AT = 3;
// A run is heavy from this long or this much output; a command needs HEAVY_RUNS heavy runs (one slow run by chance is not enough).
export const HEAVY = { ms: 5000, lines: 100, chars: 8000 };
export const HEAVY_RUNS = 2;
type Run = { ms?: number; lines: number; chars: number };
const heavy = (run: Run) => (run.ms ?? 0) >= HEAVY.ms || run.lines >= HEAVY.lines || run.chars >= HEAVY.chars;
const sizeOf = (text: string): Pick<Run, 'lines' | 'chars'> => { const body = text.replace(/\r?\n$/, ''); return { lines: body ? body.split('\n').length : 0, chars: text.length }; };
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

// Words that end or open a shell construct (`done` of a for loop, `fi`…): a line that starts with one is the script's own syntax, not a command to save.
const SHELL_WORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'in', 'select', 'function', 'time', '!', '{', '}', '(', ')', '[[', ']]', 'EOF']);
// A heredoc's body (`node - <<'EOF'` … `EOF`) is text fed to the command, not commands: it is cut out, and the line that opened it keeps its `<<EOF` so repeatable() can refuse it.
const HEREDOC = /<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/;
export function withoutHeredocs(text: string): string {
  const lines = text.split('\n'), out: string[] = [];
  for (let at = 0; at < lines.length; at++) {
    out.push(lines[at]);
    const open = !lines[at].includes('<<<') ? HEREDOC.exec(lines[at]) : null;
    if (!open) continue;
    while (at + 1 < lines.length && lines[at + 1].trim() !== open[2]) at++;
    at++; // the closing word itself
  }
  return out.join('\n');
}

// A command line split where one command ends (&&, ||, ;, |, a new line), outside quotes.
export function splitCommand(text: string): string[] {
  const line = withoutHeredocs(text), out: string[] = [];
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
  if (HEREDOC.test(part)) return ''; // a script fed in by heredoc is not a command line that can be saved
  const words = part.replace(/\s+\d?>>?\s*&?\S+/g, ' ').replace(/\s+<\s*\S+/g, ' ').replace(/\s*&\s*$/, '').trim().replace(/\s+/g, ' ');
  if (!words || SECRET.test(words)) return '';
  const tokens = words.split(' ');
  // VAR=value in front is the command's environment, not the command.
  const first = tokens.find(token => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) ?? '';
  // Something a shell would run by name or path: `c.clear()` or `done` is a fragment of a script, not a command.
  if (!first || !/^[A-Za-z0-9_./~@+-]+$/.test(first) || SHELL_WORDS.has(first) || TRIVIAL.has(first) || OUTSIDE.has(first) || first.startsWith('$') || first.startsWith('(') || first.startsWith('{')) return '';
  // A package manager's own actions (install, add, publish…) change things outside the project; its scripts (run build, test) are what repeats.
  if (/^(npm|pnpm|yarn|bun|cargo|go|poetry|uv|mvn|gradle|\.\/gradlew|dotnet|composer|mix|swift)$/.test(first) && OUTSIDE_WORDS.test(tokens[tokens.indexOf(first) + 1] ?? '')) return '';
  if (/\brm\s+-\w*r/.test(words)) return '';
  return words;
}

export type Repeat = { command: string; count: number; cwd: string; heavy: number; ms: number; lines: number };
// The heavy commands of `items` run at least REPEAT_AT times, most-run first. A call counts each of its commands once; a `cd dir` before one is kept with it.
// `results`: the agent's tool results (output, and how long each call took). ms and lines: the most a run of it took and printed.
export function repeatedCommands(items: Item[], results: ChatView['results'] = {}, at = REPEAT_AT): Repeat[] {
  const counts = new Map<string, Repeat>();
  const count = (line: string, cwd: string, run: Run) => {
    const seen = new Set<string>();
    let dir = '';
    for (const part of splitCommand(line)) {
      const cd = /^cd\s+(\S+)$/.exec(part);
      if (cd) { dir = cd[1]; continue; }
      const command = repeatable(part);
      if (!command) continue;
      if (dir.startsWith('/') || dir.startsWith('~')) continue; // somewhere else than the chat's folder
      const key = dir ? `cd ${dir} && ${command}` : command;
      if (seen.has(key)) continue;
      seen.add(key);
      const found = counts.get(key) ?? { command: key, count: 0, cwd, heavy: 0, ms: 0, lines: 0 };
      counts.set(key, { ...found, count: found.count + 1, cwd: found.cwd || cwd, heavy: found.heavy + (heavy(run) ? 1 : 0), ms: Math.max(found.ms, run.ms ?? 0), lines: Math.max(found.lines, run.lines) });
    }
  };
  for (const item of items) {
    if (item.kind === 'shell' && item.command) {
      const lines = item.lazy ? item.lazy.stdoutLines + item.lazy.stderrLines : sizeOf(item.stdout).lines + sizeOf(item.stderr).lines;
      const chars = item.lazy ? item.lazy.stdout + item.lazy.stderr : item.stdout.length + item.stderr.length;
      count(item.command, item.cwd, { ms: item.ms, lines, chars });
    } else if (item.kind === 'assistant' && !item.sub) for (const block of item.blocks) if (block.type === 'tool_use' && block.name === 'Bash' && typeof block.input?.command === 'string') {
      const result = results[block.id];
      count(block.input.command, '', { ms: result?.ms, ...(result?.lazy ? { lines: result.lazy.lines, chars: result.lazy.size } : sizeOf(result?.content ?? '')) });
    }
  }
  return [...counts.values()].filter(item => item.count >= at && item.heavy >= HEAVY_RUNS).sort((a, b) => b.count - a.count);
}

// Why the card offers it, in a few words: "한 번에 최대 12초", "출력 최대 840줄".
export function repeatWhy(repeat: Repeat): string {
  const parts = [...(repeat.ms >= HEAVY.ms ? [`한 번에 최대 ${repeat.ms >= 60_000 ? `${Math.round(repeat.ms / 60_000)}분` : `${Math.round(repeat.ms / 1000)}초`}`] : []), ...(repeat.lines >= HEAVY.lines ? [`출력 최대 ${repeat.lines.toLocaleString('ko-KR')}줄`] : [])];
  return parts.join(', ');
}

// A short name for the Command: the script or program and what it runs ("check.sh", "pnpm test", "make build").
export function repeatName(command: string): string {
  const words = command.replace(/^cd \S+ && /, '').split(' ').filter(word => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word));
  const program = (words[0] ?? '').split('/').at(-1) ?? '';
  const rest = words.slice(1).filter(word => !word.startsWith('-')).slice(0, /^(npm|pnpm|yarn|bun)$/.test(program) && words[1] === 'run' ? 2 : 1);
  return [program, ...rest].join(' ').slice(0, 60) || command.slice(0, 60);
}
