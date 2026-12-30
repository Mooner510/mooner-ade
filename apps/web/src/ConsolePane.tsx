// A plugin's console tab (plugin API v2 `console`): a person types a command, the plugin runs it and streams the output back.
// The requests go to the plugin through MoonerADE's main process, never through the local server: from the desktop window over its bridge,
// from a remote device through the remote-access plugin (console-events.ts). A device paired to view only sees the output.
import { useEffect, useRef, useState } from 'react';
import { Icon, IconButton } from './Icon';
import { ConsoleTerminal } from './ConsoleTerminal';
import { consoleReadable, consoleSendable, listenConsole as listen, sendConsole, useConsolePlugins } from './console-events';
import type { Settings } from './Editor';
import { PluginIcon, type ConsoleEvent, type ConsoleLink, type ConsoleRequest } from './PluginSettings';
import type { Leaf } from './api';
import { PhoneTerminal } from './PhoneTerminal';
import { isRemote, openNativeTerminal } from './transport';

const MAX_OUTPUT = 1024 * 1024, MAX_RUNS = 200, MAX_HISTORY = 100;
// Colour and cursor codes: the output is drawn as plain text.
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

type Chunk = { fd: 1 | 2; text: string };
type Ask = { saved: boolean; retry?: 'wrong' | 'saved-wrong' };
type Result = { tone: 'ok' | 'fail' | 'info'; text: string; time?: string };
type Confirm = { id: string; message: string; detail: string; confirmLabel: string };
type Run = { id: string; command: string; at: number; out: Chunk[]; size: number; cut: number; state: 'running' | 'done'; started: boolean; phase?: 'confirm' | 'connect'; prompt: Ask | null; result?: Result };

// A server that can open a terminal is remembered, so the tab opens as one at once instead of showing the command list until the
// connection says so. The link that follows decides: a server that no longer can sends the tab back to commands.
const ptyKey = (plugin: string) => `ade.console.pty.${plugin}`;
const rememberedPty = (plugin: string | undefined) => { try { return Boolean(plugin) && localStorage.getItem(ptyKey(plugin!)) === '1'; } catch { return false; } };
const rememberPty = (plugin: string, on: boolean) => { try { if (on) localStorage.setItem(ptyKey(plugin), '1'); else localStorage.removeItem(ptyKey(plugin)); } catch { /* storage unavailable */ } };

const seconds = (ms: number) => { const s = Math.floor(ms / 1000); return s < 60 ? `${s}초` : `${Math.floor(s / 60)}분 ${s % 60}초`; };
const duration = (ms: number | null | undefined) => ms == null ? undefined : ms < 1000 ? `${ms}ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)}초` : seconds(ms);
const EXIT_HINT: Record<number, string> = { 126: '실행할 수 없음', 127: '명령을 찾을 수 없음', 130: '중단됨', 137: '강제 종료됨', 143: '종료됨' };
const CANCELLED = '취소했습니다.';

const finished = (event: ConsoleEvent & { op: 'exit' }): Result => {
  const time = duration(event.durationMs);
  if (event.timedOut) return { tone: 'fail', text: '시간 초과', time };
  if (event.signal) return { tone: 'fail', text: `${event.signal} 신호로 끝남`, time };
  if (event.code === 0) return { tone: 'ok', text: '완료', time };
  return { tone: 'fail', text: `실패, 종료 코드 ${event.code ?? '?'}${event.code != null && EXIT_HINT[event.code] ? ` (${EXIT_HINT[event.code]})` : ''}`, time };
};

// New output at the end; past MAX_OUTPUT the oldest text goes (the end of a long output is where a failure shows).
function append(run: Run, fd: 1 | 2, text: string): Run {
  const last = run.out.at(-1);
  let out = last?.fd === fd ? [...run.out.slice(0, -1), { fd, text: last.text + text }] : [...run.out, { fd, text }];
  let size = run.size + text.length, cut = run.cut;
  while (size > MAX_OUTPUT && out.length) {
    const over = size - MAX_OUTPUT, head = out[0];
    if (head.text.length <= over) { out = out.slice(1); size -= head.text.length; cut += head.text.length; }
    else { out = [{ ...head, text: head.text.slice(over) }, ...out.slice(1)]; size -= over; cut += over; }
  }
  return { ...run, out, size, cut, started: true, prompt: null };
}

// What a run that has not finished is waiting for.
const waiting = (run: Run) => run.prompt ? 'sudo 비밀번호를 기다리는 중'
  : run.phase === 'confirm' && !run.started ? isRemote ? '아래 확인에서 열기를 누르면 실행됩니다' : 'MoonerADE 확인 창에서 열기를 누르면 실행됩니다'
  : run.phase === 'connect' && !run.started ? '서버에 연결하는 중' : run.started ? '실행 중' : '요청을 보내는 중';

// Own timer, so a second ticking does not redraw the output.
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const timer = setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 1000); return () => clearInterval(timer); }, []);
  return <>{seconds(Math.max(0, now - since))}</>;
}

// The connection to the server: who the console is connected as, and whether the next command will ask to be opened first.
function Link({ link }: { link: ConsoleLink | null }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!link?.until) return; const timer = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(timer); }, [link?.until]);
  if (!link) return null;
  const locked = link.state === 'ready' && link.until != null && link.until <= now;
  const text = link.state === 'ready' ? `${link.who ?? '연결됨'}${locked ? ', 잠김' : ''}` : link.state === 'connecting' ? '연결 중' : link.state === 'off' ? '설정 필요' : '연결 안 됨';
  return <span className="console-link" data-state={link.state} data-locked={locked || undefined} data-tip={link.text}><span className="console-dot" aria-hidden="true" />{text}</span>;
}

export function ConsolePane({ leaf, focused, visible, settings, onFocus, onClose }: { leaf: Leaf; focused: boolean; visible: boolean; settings: Settings; onFocus(id: string): void; onClose(id: string): void }) {
  const plugin = useConsolePlugins()?.find(item => item.id === leaf.plugin);
  const readable = consoleReadable(), sendable = consoleSendable(), ready = Boolean(sendable && plugin?.console);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [runs, setRuns] = useState<Run[]>([]), [link, setLink] = useState<ConsoleLink | null>(null), [copied, setCopied] = useState<string | null>(null);
  const [text, setText] = useState(''), [password, setPassword] = useState(''), [save, setSave] = useState(false);
  const [terminal, setTerminal] = useState(() => rememberedPty(leaf.plugin));
  const history = useRef<string[]>([]), cursor = useRef(-1), scroller = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null);
  // `mine`: runs this tab started. `theirs`: runs started elsewhere (the PC's window, another device) that a remote tab shows too.
  const mine = useRef(new Set<string>()), theirs = useRef(new Set<string>()), linkState = useRef<ConsoleLink['state'] | null>(null);
  const update = (id: string, change: (run: Run) => Run) => setRuns(list => list.map(run => run.id === id ? change(run) : run));
  const send = (request: ConsoleRequest) => sendConsole(leaf.plugin!, request);

  useEffect(() => listen(event => {
    if (event.plugin !== leaf.plugin) return;
    if (event.op === 'link') {
      linkState.current = event.state; setLink({ state: event.state, who: event.who, text: event.text, until: event.until, pty: event.pty });
      if (event.state === 'ready') { setTerminal(event.pty === true); rememberPty(leaf.plugin!, event.pty === true); }
      return;
    }
    // A confirmation a request of this device set off (only a remote device gets them): answered here instead of in a dialog on the PC.
    if (event.op === 'confirm') { if (sendable) setConfirm({ id: event.id, message: event.message, detail: event.detail, confirmLabel: event.confirmLabel }); return; }
    if (event.op === 'confirmed') { setConfirm(current => current?.id === event.id ? null : current); return; }
    if (event.op === 'command') {
      if (mine.current.has(event.run) || theirs.current.has(event.run)) return;
      theirs.current.add(event.run);
      setRuns(list => [...list, { id: event.run, command: event.command, at: Date.now(), out: [], size: 0, cut: 0, state: 'running' as const, started: false, prompt: null }].slice(-MAX_RUNS));
      return;
    }
    if (!mine.current.has(event.run) && !theirs.current.has(event.run)) return;
    if (event.op === 'started') update(event.run, run => ({ ...run, started: true }));
    else if (event.op === 'phase') update(event.run, run => ({ ...run, phase: event.phase }));
    else if (event.op === 'out') update(event.run, run => append(run, event.fd, event.data.replace(ANSI, '')));
    else if (event.op === 'prompt') update(event.run, run => ({ ...run, started: true, prompt: { saved: event.saved === true, retry: event.retry } }));
    else if (event.op === 'exit' || event.op === 'error') {
      mine.current.delete(event.run); theirs.current.delete(event.run);
      update(event.run, run => ({ ...run, state: 'done', prompt: null, result: event.op === 'exit' ? finished(event) : { tone: event.message === CANCELLED ? 'info' : 'fail', text: event.message } }));
    }
  }), [leaf.plugin]);
  // The plugin stopped under its running commands: nothing more will come for them.
  useEffect(() => {
    if (plugin?.state === 'running') return;
    linkState.current = null; setLink(null); setConfirm(null);
    if (!mine.current.size && !theirs.current.size) return;
    mine.current.clear(); theirs.current.clear();
    setRuns(list => list.map(run => run.state === 'running' ? { ...run, state: 'done', prompt: null, result: { tone: 'fail', text: '플러그인이 멈췄습니다.' } } : run));
  }, [plugin?.state]);
  // Connect before the first command, so a command does not wait for the connection (nothing is unlocked by this).
  useEffect(() => {
    if (!ready) return;
    const warm = () => void send({ op: 'warm' })?.catch(() => {});
    warm();
    const back = () => { if (linkState.current === 'down') warm(); };
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [ready]);
  // Closing the tab stops what it started.
  useEffect(() => () => { for (const run of mine.current) void sendConsole(leaf.plugin!, { op: 'signal', run, signal: 'TERM' })?.catch(() => {}); }, []);
  useEffect(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; }, [runs]);

  function start() {
    const command = text.trim();
    if (!command || !ready) return;
    const id = crypto.randomUUID();
    mine.current.add(id);
    history.current = [command, ...history.current.filter(item => item !== command)].slice(0, MAX_HISTORY); cursor.current = -1;
    setRuns(list => [...list, { id, command, at: Date.now(), out: [], size: 0, cut: 0, state: 'running' as const, started: false, prompt: null }].slice(-MAX_RUNS));
    setText('');
    send({ op: 'run', run: id, command })?.catch((error: Error) => { mine.current.delete(id); update(id, run => ({ ...run, state: 'done', result: { tone: 'fail', text: error.message } })); });
  }
  const running = runs.filter(run => run.state === 'running'), asking = running.find(run => run.prompt);
  const stop = (run: Run) => void send({ op: 'signal', run: run.id, signal: 'INT' })?.catch(() => {});
  function answer() {
    if (!asking?.prompt || (!password && !asking.prompt.saved)) return;
    void send({ op: 'password', run: asking.id, ...(password && { value: password, save }) })?.catch(() => {});
    update(asking.id, run => ({ ...run, prompt: null }));
    setPassword(''); setSave(false); input.current?.focus();
  }
  function decide(ok: boolean) {
    if (!confirm) return;
    void send({ op: 'confirm', id: confirm.id, ok })?.catch(() => {});
    setConfirm(null);
  }
  function copy(run: Run) {
    void navigator.clipboard?.writeText(run.out.map(chunk => chunk.text).join('')).then(() => { setCopied(run.id); setTimeout(() => setCopied(current => current === run.id ? null : current), 1500); }, () => {});
  }
  function again(run: Run) { setText(run.command); cursor.current = -1; input.current?.focus(); }
  function onKey(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); start(); return; }
    if (event.key === 'c' && event.ctrlKey && !window.getSelection()?.toString() && running.length) { event.preventDefault(); stop(running.at(-1)!); return; }
    const el = event.currentTarget, single = !el.value.includes('\n');
    if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && single && history.current.length) {
      event.preventDefault();
      cursor.current = Math.max(-1, Math.min(history.current.length - 1, cursor.current + (event.key === 'ArrowUp' ? 1 : -1)));
      setText(cursor.current < 0 ? '' : history.current[cursor.current]);
    }
  }

  const note = !readable ? '이 화면에서는 쓸 수 없습니다. PC의 MoonerADE에서 여세요.'
    : !plugin ? '플러그인을 찾을 수 없습니다.' : !plugin.console ? '플러그인이 실행 중이 아닙니다.' : !sendable ? '보기 전용 연결이라 출력만 보입니다.' : null;
  const confirmCard = confirm && <div className="console-password console-confirm" role="alertdialog" aria-label={confirm.message}>
    <div className="console-password-head"><span>{confirm.message}</span></div>
    {confirm.detail && <div className="console-confirm-detail">{confirm.detail}</div>}
    <div className="console-password-row console-confirm-row"><button type="button" onClick={() => decide(false)}>취소</button><button type="button" className="primary" autoFocus onClick={() => decide(true)}>{confirm.confirmLabel}</button></div>
  </div>;
  const ask = asking?.prompt;
  const terminalMode = terminal && ready;
  return <section className={`terminal-pane console-pane ${focused ? 'focused' : ''}`} data-term={terminalMode || undefined} data-feedback-region="콘솔 pane" onMouseDownCapture={() => onFocus(leaf.id)} onFocus={() => onFocus(leaf.id)}>
    <div className="pane-tools" role="toolbar" aria-label="콘솔">
      <span className="pane-title"><span className="pane-mark">{plugin ? <PluginIcon plugin={plugin} size={12} /> : null}</span><span className="pane-label">{plugin?.name ?? '콘솔'}</span><Link link={readable && plugin?.console ? link : null} /></span>
      <span className="pane-actions">{!terminalMode && runs.length > 0 && !running.length && <IconButton icon="trash" label="지우기" onClick={() => setRuns([])} />}<IconButton icon="x" label="pane 닫기" onClick={() => onClose(leaf.id)} /></span>
    </div>
    {terminalMode && openNativeTerminal ? <PhoneTerminal id={leaf.id} front={visible && focused} target={() => ({ k: 'open-console', plugin: leaf.plugin!, name: plugin?.name ?? '콘솔' })} />
      : terminalMode ? <><ConsoleTerminal plugin={leaf.plugin!} link={link} running={plugin?.state === 'running'} focused={focused} settings={settings} onExit={() => onClose(leaf.id)} />{confirmCard && <div className="console-dock">{confirmCard}</div>}</> : <>
    <div className="console-scroll" ref={scroller}>
      {runs.map(run => <div key={run.id} className="console-run" data-state={run.state} data-tone={run.result?.tone}>
        <div className="console-command"><span aria-hidden="true">$</span><span>{run.command}</span>
          {run.state === 'running' && <button type="button" className="console-stop" onClick={() => stop(run)}>중지</button>}</div>
        {run.cut > 0 && <div className="console-note-line">출력이 1MB를 넘어 앞부분 {run.cut.toLocaleString()}자는 표시하지 않습니다.</div>}
        {run.out.length > 0 && <pre className="console-out">{run.out.map((chunk, index) => <span key={index} data-fd={chunk.fd}>{chunk.text}</span>)}</pre>}
        {run.state === 'running'
          ? <div className="console-live" data-waiting={run.prompt ? 'password' : undefined}><span className="icon-spin" aria-hidden="true" /><span>{waiting(run)}</span><span className="console-time"><Elapsed since={run.at} /></span></div>
          : run.result && <div className="console-result" data-tone={run.result.tone}>
            <Icon name={run.result.tone === 'ok' ? 'check' : run.result.tone === 'fail' ? 'error' : 'info'} size={13} />
            <span>{run.result.text}{run.result.tone === 'ok' && !run.out.length ? ', 출력 없음' : ''}</span>
            {run.result.time && <span className="console-time">{run.result.time}</span>}
            <span className="console-actions">
              {run.out.length > 0 && <IconButton icon={copied === run.id ? 'check' : 'copy'} size={13} label="출력 복사" onClick={() => copy(run)} />}
              <IconButton icon="enter" size={13} label="다시 입력" onClick={() => again(run)} />
            </span>
          </div>}
      </div>)}
    </div>
    <div className="console-dock">
      {note && <div className="console-note">{note}</div>}
      {confirmCard}
      {asking && ask && <form className="console-password" onSubmit={event => { event.preventDefault(); answer(); }}>
        <div className="console-password-head"><span>sudo 비밀번호</span><code title={asking.command}>{asking.command}</code></div>
        {ask.retry && <div className="console-password-note">{ask.retry === 'saved-wrong' ? '저장한 비밀번호가 맞지 않아 지웠습니다. 다시 입력하세요.' : '비밀번호가 맞지 않습니다. 다시 입력하세요.'}</div>}
        <div className="console-password-row">
          <input type="password" autoFocus autoComplete="off" value={password} placeholder={ask.saved ? '다른 비밀번호는 여기에 입력' : '비밀번호'} aria-label="sudo 비밀번호" onChange={event => setPassword(event.target.value)} />
          <label><input type="checkbox" checked={save} disabled={!password} onChange={event => setSave(event.target.checked)} />저장</label>
          <button type="submit" className="primary" disabled={!password && !ask.saved}>{!password && ask.saved ? '저장한 비밀번호로 입력' : '입력'}</button>
        </div>
      </form>}
      <div className="chat-composer console-composer">
        <textarea ref={input} rows={1} value={text} disabled={!ready} placeholder={ready ? '명령' : ''} aria-label="명령" spellCheck={false}
          onChange={event => { setText(event.target.value); cursor.current = -1; }} onKeyDown={onKey} />
      </div>
    </div></>}
  </section>;
}
