import { useEffect, useState } from 'react';
import { api } from './api';
import { can } from './transport';

// Where the file a chip names is. The server answers from `ide/resolve` (it resolves the path the way a click does, from the chat's folder): the absolute path, or
// `missing`, so the chip and the menu never disagree. One question per path is reused for 15 seconds, and at most 6 run at once: a long reply can carry dozens of chips.
type Key = { projectId?: string; chatId?: string; path: string };
const TTL = 15_000, MAX_RUNNING = 6;
const answers = new Map<string, { at: number; value: Promise<FileAnswer> }>();
const waiting: (() => void)[] = [];
let running = 0;

function slot<T>(work: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => { running++; work().then(resolve, reject).finally(() => { running--; waiting.shift()?.(); }); };
    if (running < MAX_RUNNING) start(); else waiting.push(start);
  });
}

// the absolute path: there, false: not there, null: not known (a phone that may not ask, or the server did not answer).
export type FileAnswer = string | false | null;
function fileTarget({ projectId, chatId, path }: Key): Promise<FileAnswer> {
  if (!can('ide/resolve')) return Promise.resolve(null);
  const id = `${projectId ?? ''}\0${chatId ?? ''}\0${path}`, hit = answers.get(id);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  const value = slot(() => api<{ path: string; missing?: boolean }>('ide/resolve', { projectId, chatId, path, editor: false }).then(reply => !reply.missing && reply.path, () => null));
  answers.set(id, { at: Date.now(), value });
  if (answers.size > 500) answers.delete(answers.keys().next().value!);
  return value;
}

export function useFileTarget(key: Key, enabled = true): FileAnswer {
  const [target, setTarget] = useState<FileAnswer>(null);
  useEffect(() => {
    if (!enabled) { setTarget(null); return; }
    let live = true;
    void fileTarget(key).then(value => { if (live) setTarget(value); });
    return () => { live = false; };
  }, [key.projectId, key.chatId, key.path, enabled]);
  return target;
}
