import fs from 'node:fs';

// What git itself changes (a commit, checkout, fetch, `git add` from a terminal or another tool) is under .git, which the project watcher skips.
// One watcher per git folder tells the windows (`git/changed`) instead of every window running `git status` every few seconds to find out.
// Object writes, hooks, lock files and ADE's own snapshot refs (refs/ade, a turn's start and end) are not news for the Git panel.
const IGNORED = /(^|[\\/])(objects|lfs|hooks|rr-cache|refs[\\/]ade|logs[\\/]refs[\\/]ade)([\\/]|$)|\.lock$|(^|[\\/])(gc\.pid|gc\.log)$/;

// `dirs`: the git folder and its shared (common) folder; the same folder twice is watched once. `watching` turns false when a watcher fails
// (the caller then trusts polling again).
export function watchGitFolders(dirs, notify, { delay = 300 } = {}) {
  const watchers = [];
  let timer = null, closed = false;
  const close = () => {
    if (closed) return;
    closed = true; clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
  };
  const fire = name => {
    if (closed || (name && IGNORED.test(String(name)))) return;
    if (timer) return;
    timer = setTimeout(() => { timer = null; if (!closed) notify(); }, delay);
    timer.unref?.();
  };
  for (const dir of new Set(dirs.filter(Boolean))) {
    try {
      const watcher = fs.watch(dir, { recursive: true }, (_event, name) => fire(name));
      watcher.on('error', close);
      watchers.push(watcher);
    } catch { close(); break; }
  }
  if (!watchers.length) close();
  return { close, get watching() { return !closed; } };
}
