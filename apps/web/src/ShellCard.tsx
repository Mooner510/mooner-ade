import { memo, useEffect, useMemo, useState } from 'react';
import type { Item } from './chat-model';
import { shellDuration, shellStalled, shellVerdict, stripAnsi, terminalAdvice } from './chat-shell';
import { Collapse } from './Collapse';
import { Icon } from './Icon';
import { CodeBlock } from './Markdown';
import { copyText } from './toast';
import { LazyMore, useLazyOutput, type LazyFetch } from './lazy-output';

type ShellItem = Extract<Item, { kind: 'shell' }>;
// What the card draws at once; "전체 보기" shows the rest. The stored record is never cut: the whole output stays in the chat's events and "복사" copies all of it.
const CLIP = 6000, WHOLE = 400_000;
const SHELL_LANG = (shell?: string) => /pwsh|powershell|cmd|명령/i.test(shell ?? '') ? 'powershell' : 'bash';
const tail = (value: string, max: number) => value.length > max ? `… (앞의 ${(value.length - max).toLocaleString()}자 생략)\n${value.slice(-max)}` : value;

// `lines`: how many lines there are in all, when `text` is only the head of it (`partial`: "더 보기" below it asks for the rest, so the card has no "전체 보기" of its own).
function Stream({ label, text, error, lines: total, partial }: { label: string; text: string; error?: boolean; lines?: number; partial?: boolean }) {
  const [full, setFull] = useState(false), clean = useMemo(() => stripAnsi(text).replace(/\n+$/, ''), [text]);
  if (!clean) return null;
  const lines = total ?? clean.split('\n').length, long = !partial && (clean.length > CLIP || clean.split('\n').length > 24);
  const shown = full ? (clean.length > WHOLE ? `${clean.slice(0, WHOLE)}\n… (화면에는 앞의 ${WHOLE.toLocaleString()}자만 그립니다. 나머지 ${(clean.length - WHOLE).toLocaleString()}자는 기록에 있고 복사로 가져갈 수 있습니다)` : clean) : tail(clean, CLIP);
  return <div className={`chat-tool-result chat-shell-stream${error ? ' stderr' : ''}`}>
    <div className="chat-tool-result-head"><small className="chat-shell-label">{label}{lines > 1 && <span>{lines.toLocaleString()}줄</span>}</small>
      {!partial && <button type="button" className="chat-tool-copy" aria-label={`${label} 복사`} onClick={() => copyText(stripAnsi(text).replace(/\n+$/, ''))}><Icon name="copy" size={13} />복사</button>}</div>
    <pre className={full ? 'full' : undefined}>{shown}</pre>
    {long && <button type="button" className="chat-command-more" onClick={() => setFull(value => !value)}>{full ? '접기' : '전체 보기'}</button>}
  </div>;
}

/** A `!command` the user ran from the composer: command, how it ended, and its output. Drawn like a tool card, but it is the user's own run (no approval, not the agent's). */
// `note`: only the newest `!` card carries the "goes to the agent with your next message" line (`pending` = how many waiting cards it covers).
// A remote page gets a long output without its text (`item.lazy`): the first step shows the head of each stream, "더 보기" the rest.
function LazyStreams({ item, fetch }: { item: ShellItem; fetch: LazyFetch }) {
  const out = useLazyOutput(item.id, fetch), { data } = out;
  if (!data) return <LazyMore rest={0} state={out.state} onMore={out.more} onRetry={out.retry} />;
  const rest = ((data.stdoutSize ?? 0) - (data.stdout?.length ?? 0)) + ((data.stderrSize ?? 0) - (data.stderr?.length ?? 0));
  const lazy = item.lazy!;
  return <><Stream label="출력" text={data.stdout ?? ''} lines={lazy.stdoutLines} partial={(data.stdout?.length ?? 0) < (data.stdoutSize ?? 0)} /><Stream label="오류 출력" text={data.stderr ?? ''} lines={lazy.stderrLines} partial={(data.stderr?.length ?? 0) < (data.stderrSize ?? 0)} error /><LazyMore rest={rest} state={out.state} onMore={out.more} onRetry={out.retry} /></>;
}

export const ShellCard = memo(function ShellCard({ item, onStop, onSkip, onWatch, onFetch, enter, note }: { item: ShellItem; onStop(id: string): void; onSkip(id: string, on: boolean): void; onWatch?: ((id: string, on: boolean) => void) | null; onFetch?: LazyFetch; enter?: true; note?: { pending: number } }) {
  const [open, setOpen] = useState(!(item.setup && item.status === 'done')), running = item.status === 'running';
  // A worktree's setup step that went fine folds to its one line once done: its output is there on a click, the thread stays short.
  useEffect(() => { if (item.setup && item.status === 'done') setOpen(false); }, [item.setup, item.status]);
  // A remote device gets a running command's output only while this card is open.
  useEffect(() => { if (!running || !open || !onWatch) return; onWatch(item.id, true); return () => onWatch(item.id, false); }, [running, open, onWatch, item.id]);
  // Elapsed time and the "waiting for input?" hint need a clock only while the run is open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (!running) return; setNow(Date.now()); const timer = setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 1000); const shown = () => { if (!document.hidden) setNow(Date.now()); }; document.addEventListener('visibilitychange', shown); return () => { clearInterval(timer); document.removeEventListener('visibilitychange', shown); }; }, [running]);
  const verdict = shellVerdict(item), stalled = shellStalled(item, now), advice = terminalAdvice(item, stalled);
  const state = running ? 'running' : item.status === 'done' ? 'done' : item.status === 'stopped' || item.status === 'interrupted' ? 'refused' : 'error';
  const ms = running ? now - item.startedAt : item.ms, empty = !item.lazy && !item.stdout.trim() && !item.stderr.trim();
  // A worktree's setup command (`.ade/worktree.json`) is ADE's run in that worktree: titled as such, and never handed to the agent.
  return <div className={`chat-tool chat-shell ${state}`} data-tool={item.setup ? 'WorktreeSetup' : 'UserShell'} data-shell-status={item.status} data-enter={enter}>
    <button type="button" className="chat-tool-head" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <span className="icon material-symbols-outlined" style={{ fontSize: 16 }} aria-hidden="true">terminal</span>
      <strong>{item.setup ? '준비 명령' : '!'}</strong><span className="chat-tool-summary" title={item.command}>{item.command.split('\n')[0]}</span>
      <span className={`chat-shell-verdict ${verdict.tone}`}>{verdict.text}</span>
      {verdict.detail && <span className="chat-shell-meta">{verdict.detail}</span>}
      {ms != null && <span className="chat-shell-meta">{shellDuration(ms)}</span>}
      <span className="chat-tool-state" aria-label={[verdict.text, verdict.detail].filter(Boolean).join(' ')}>
        {running ? <><span className="stop-task" role="button" tabIndex={0} title="이 명령 중단" aria-label="이 명령 중단" onClick={event => { event.stopPropagation(); onStop(item.id); }} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); onStop(item.id); } }} /><i className="chat-spin" /></>
          : state === 'done' ? <Icon name="check" size={13} /> : state === 'error' ? <Icon name="x" size={13} /> : <Icon name="block" size={13} />}
      </span>
      <Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} />
    </button>
    <Collapse open={open}><div className="chat-tool-body">
      <CodeBlock code={item.command} lang={SHELL_LANG(item.shell)} />
      <p className="chat-shell-where"><span title={item.cwd}>{item.cwd}</span>{item.shell && <span className="chat-shell-name">{item.shell}</span>}</p>
      {item.lazy && onFetch ? <LazyStreams item={item} fetch={onFetch} /> : <>
        <Stream label="출력" text={item.stdout} />
        <Stream label="오류 출력" text={item.stderr} error />
      </>}
      {!running && empty && item.status !== 'error' && <p className="chat-tool-note">(출력 없음)</p>}
      {item.error && <p className="chat-tool-note">{item.error}</p>}
      {advice && <p className="chat-tool-note chat-shell-advice"><Icon name="terminal" size={13} />{advice}</p>}
      {item.setup ? null : !running && item.status !== 'error' && (item.sent ? note && <p className="chat-tool-note chat-shell-sent">다음 메시지와 함께 에이전트에게 전달했습니다.</p>
        : <p className="chat-tool-note chat-shell-sent">{item.skipped ? '이 실행 결과는 에이전트에게 전달하지 않습니다.' : !note ? '' : note.pending > 1 ? `위 실행 결과 ${note.pending}건이 다음에 보내는 메시지와 함께 에이전트에게 전달됩니다.` : '다음에 보내는 메시지와 함께 에이전트에게 전달됩니다.'} <button type="button" className="chat-command-more" onClick={() => onSkip(item.id, !item.skipped)}>{item.skipped ? '다시 포함하기' : '이 메시지는 제외하기'}</button></p>)}
    </div></Collapse>
  </div>;
});
