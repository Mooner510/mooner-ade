// The repeat card (docs/SCHEDULER.md "반복 감지"): at the end of a chat, once a turn is over, when the chat ran the same heavy command three times or more
// (by the AI agent or the user's `!command`). One click saves it as a shell Command of the project; "다시 묻지 않기" stops asking for it in this project.
// It has the hand-over card's look (orchestration/SuggestCard.tsx).
import { useEffect, useMemo, useRef, useState } from 'react';
import { lastIndexWhere, type ChatView, type Item } from '../chat-model';
import { Icon } from '../Icon';
import { josa } from './josa';
import { repeatedCommands, repeatName, repeatWhy } from './repeat';
import '../orchestration/orchestration.css';
import './scheduler.css';

type Props = { root: string; items: Item[]; results: ChatView['results']; idle: boolean; call<T = any>(action: string, input?: object): Promise<T>; report(cause: unknown): void };
const inside = (folder: string, root: string) => folder === root || folder.startsWith(`${root.replace(/[\\/]+$/, '')}/`);

export function RepeatCard({ root, items, results, idle, call, report }: Props) {
  // After /clear the old thread stays above a divider but is no longer this chat: only what came after the last divider counts, so a cleared chat shows no card.
  const repeats = useMemo(() => repeatedCommands(items.slice(lastIndexWhere(items, item => item.kind === 'divider') + 1), results), [items, results]);
  const cleared = items.filter(item => item.kind === 'divider').length;
  const asked = repeats.map(item => item.command).join('\n');
  // Of the repeated commands, those the server says are neither saved nor dismissed. Asked again only when the list itself changes, after a turn.
  const [open, setOpen] = useState<string[]>([]), [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [name, setName] = useState(''), [busy, setBusy] = useState(false), [saved, setSaved] = useState('');
  useEffect(() => {
    if (!idle || !asked) return;
    let live = true;
    void call<{ commands: string[] }>('sched/suggest/check', { root, commands: asked.split('\n') }).then(next => { if (live) setOpen(next.commands); }, () => {});
    return () => { live = false; };
  }, [idle, asked, root]);
  const shown = repeats.find(item => open.includes(item.command) && !closed.has(item.command));
  useEffect(() => { setName(shown ? repeatName(shown.command) : ''); }, [shown?.command]);
  useEffect(() => { setSaved(''); }, [cleared]); // the "saved" line belongs to the thread it was made in
  const card = useRef<HTMLElement>(null);
  useEffect(() => { if (shown && idle) card.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [shown?.command, idle]);
  if (saved) return <section ref={card} className="orch-suggest sched-repeat-done" aria-label="스케줄러에 등록함">
    <p className="orch-suggest-text"><Icon name="check" size={14} /><span>스케줄러에 <b>{saved}</b>{`${josa(saved, '으로/로')} 등록했어요.`}</span></p>
    <button type="button" onClick={() => setSaved('')}>닫기</button>
  </section>;
  if (!shown || !idle) return null;
  const close = (command: string) => setClosed(previous => new Set(previous).add(command));
  const dismiss = () => { close(shown.command); void call('sched/suggest/dismiss', { root, command: shown.command }).catch(report); };
  const save = () => {
    const title = name.trim() || repeatName(shown.command);
    setBusy(true);
    const cwd = shown.cwd && shown.cwd !== root && inside(shown.cwd, root) ? { cwd: shown.cwd } : {};
    void call('sched/command/upsert', { command: { kind: 'shell', name: title, scope: { type: 'project', root }, shell: { source: 'inline', script: shown.command, ...cwd } } })
      .then(() => { close(shown.command); setSaved(title); }, report).finally(() => setBusy(false));
  };
  return <section ref={card} className="orch-suggest" aria-label="스케줄러에 등록 제안" aria-busy={busy || undefined}>
    <p className="orch-suggest-text"><Icon name="clock" size={14} /><span><code>{shown.command}</code>{`${josa(shown.command, '을/를')} 이 채팅에서 ${shown.count}번 실행했어요(${repeatWhy(shown)}). 스케줄러에 등록할까요?`}</span></p>
    <div className="orch-suggest-actions sched-repeat-row">
      <label className="sched-repeat-name"><span className="orch-suggest-caption">이름</span>
        <input value={name} disabled={busy} maxLength={60} onChange={event => setName(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) save(); }} aria-label="Command 이름" /></label>
      <button type="button" disabled={busy} onClick={() => close(shown.command)}>닫기</button>
      <button type="button" disabled={busy} onClick={dismiss}>다시 묻지 않기</button>
      <button type="button" className="primary" disabled={busy} onClick={save}>등록</button>
    </div>
  </section>;
}
