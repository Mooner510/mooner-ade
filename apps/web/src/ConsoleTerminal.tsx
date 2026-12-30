// The terminal mode of a console tab (plugin API v2 `console.pty`): one interactive shell on the server's pseudo terminal,
// drawn by xterm with the same font, colours and options as the app's terminals. What reaches the plugin is only what a
// person types in this tab (`input`); like the command mode it goes through MoonerADE's main process, never the local server.
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef, useState } from 'react';
import { listenConsole, sendConsole, useScreenPresent } from './console-events';
import type { Settings } from './Editor';
import { terminalTheme, xtermOptions } from './Panes';
import type { ConsoleEvent, ConsoleLink, ConsoleRequest } from './PluginSettings';
import { isRemote } from './transport';

// One input message holds at most 64 KiB; a big paste goes in pieces.
const INPUT_CHUNK = 16 * 1024;
type Status = { state: 'opening' | 'running' | 'ended'; phase?: 'confirm' | 'connect' };

const ended = (event: ConsoleEvent & { op: 'exit' }) => event.timedOut ? '시간 제한으로 끝났습니다'
  : event.signal ? `${event.signal} 신호로 끝났습니다` : event.code === 0 ? '세션이 끝났습니다' : `세션이 끝났습니다. 종료 코드 ${event.code ?? '?'}`;

export function ConsoleTerminal({ plugin, link, running, focused, settings, onExit }: { plugin: string; link: ConsoleLink | null; running: boolean; focused: boolean; settings: Settings; onExit(): void }) {
  const host = useRef<HTMLDivElement>(null), term = useRef<Terminal | null>(null), fit = useRef<FitAddon | null>(null);
  const run = useRef<string | null>(null), statusRef = useRef<Status['state']>('opening'), settingsRef = useRef(settings);
  const screenId = useRef(crypto.randomUUID()), idleStopped = useRef(false), reopen = useRef<() => void>(() => {});
  const present = useScreenPresent(focused), presentRef = useRef(present);
  const onExitRef = useRef(onExit);
  settingsRef.current = settings;
  presentRef.current = present;
  onExitRef.current = onExit;
  // sudo waits for the password on this terminal: `saved` offers the one kept in the plugin's settings, `wrong` says it was refused.
  const [prompt, setPrompt] = useState<'saved' | 'wrong' | null>(null);
  const [status, setStatus] = useState<Status>({ state: 'opening' }), [now, setNow] = useState(Date.now());
  const change = (next: Status) => { statusRef.current = next.state; setStatus(next); if (next.state !== 'running') setPrompt(null); };
  const send = (request: ConsoleRequest) => sendConsole(plugin, request);

  // Ends the session in the screen (not on the server: the plugin already knows, or was told to stop).
  const finish = (id: string, text: string) => {
    if (run.current !== id) return;
    run.current = null;
    term.current?.write(`\r\n\x1b[2m[${text}. Enter를 누르면 다시 시작합니다]\x1b[0m\r\n`);
    change({ state: 'ended' });
  };
  const open = () => {
    const terminal = term.current;
    if (!terminal) return;
    const id = crypto.randomUUID();
    run.current = id;
    terminal.reset();
    change({ state: 'opening' });
    fit.current?.fit();
    send({ op: 'pty', run: id, cols: terminal.cols, rows: terminal.rows })?.catch((error: Error) => finish(id, error.message));
  };

  useEffect(() => {
    const terminal = new Terminal({ ...xtermOptions(settingsRef.current), allowProposedApi: true, theme: terminalTheme(host.current!) });
    const addon = new FitAddon();
    terminal.loadAddon(addon); terminal.loadAddon(new Unicode11Addon()); terminal.unicode.activeVersion = '11';
    terminal.open(host.current!);
    term.current = terminal; fit.current = addon;
    terminal.onData(data => {
      const id = run.current;
      if (!id) { if (statusRef.current === 'ended' && data === '\r') open(); return; }
      if (statusRef.current !== 'running') return;
      if (!/^\x1b[[\]P]/.test(data)) setPrompt(null);
      for (let at = 0; at < data.length; at += INPUT_CHUNK) void send({ op: 'input', run: id, data: data.slice(at, at + INPUT_CHUNK) })?.catch(() => {});
    });
    terminal.onResize(({ cols, rows }) => { if (run.current && statusRef.current === 'running') void send({ op: 'resize', run: run.current, cols, rows })?.catch(() => {}); });
    const off = listenConsole(event => {
      if (event.plugin !== plugin || !('run' in event) || event.op === 'command' || event.run !== run.current) return;
      if (event.op === 'started') change({ state: 'running' });
      else if (event.op === 'phase') { if (statusRef.current === 'opening') change({ state: 'opening', phase: event.phase }); }
      else if (event.op === 'out') { setPrompt(null); terminal.write(event.data); }
      else if (event.op === 'prompt') setPrompt(event.saved ? 'saved' : event.retry ? 'wrong' : null);
      else if (event.op === 'exit' && event.signal === 'IDLE') {
        if (run.current !== event.run) return;
        run.current = null;
        idleStopped.current = true;
        change({ state: 'ended' });
        if (presentRef.current) queueMicrotask(() => { if (idleStopped.current) { idleStopped.current = false; reopen.current(); } });
        else terminal.write('\r\n\x1b[2m[사용하지 않아 멈췄습니다. 이 화면으로 돌아오면 다시 연결됩니다]\x1b[0m\r\n');
      }
      else if (event.op === 'exit') {
        if (!event.timedOut && event.signal === null && event.code !== null && event.code >= 0) {
          run.current = null;
          onExitRef.current();
        } else finish(event.run, ended(event));
      }
      else if (event.op === 'error') finish(event.run, event.message);
    });
    const observer = new ResizeObserver(() => { if (host.current?.clientWidth && host.current.clientHeight) addon.fit(); });
    observer.observe(host.current!);
    open();
    reopen.current = open;
    return () => {
      off(); observer.disconnect();
      // Closing the tab ends its shell.
      if (run.current) void send({ op: 'signal', run: run.current, signal: 'TERM' })?.catch(() => {});
      run.current = null; terminal.dispose(); term.current = null; fit.current = null;
    };
  }, [plugin]);

  // The plugin stopped under the session: nothing more will come for it.
  useEffect(() => { if (!running && run.current) finish(run.current, '플러그인이 멈췄습니다'); }, [running]);
  // The app's terminal settings and theme apply here too.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const terminal = term.current;
      if (!terminal) return;
      terminal.options.theme = terminalTheme(host.current ?? undefined);
      Object.assign(terminal.options, xtermOptions(settings));
      if (host.current?.clientWidth) fit.current?.fit();
    });
    return () => cancelAnimationFrame(frame);
  }, [settings.theme, settings.terminalFontSize, settings.terminalFont, settings.terminalFontWeight, settings.lineHeight, settings.letterSpacing, settings.cursorBlink, settings.cursorStyle, settings.scrollback,
    settings.scrollSensitivity, settings.minimumContrast, settings.wordSeparator, settings.boldBright, settings.optionAsMeta]);
  useEffect(() => { if (focused) term.current?.focus(); }, [focused]);
  // The plugin hangs a quiet terminal up when this screen is not in front. Tell it, and open a new one the moment it is.
  useEffect(() => {
    const tell = (on: boolean) => { void send({ op: 'focus', id: screenId.current, on })?.catch(() => {}); };
    tell(present);
    if (present && idleStopped.current) { idleStopped.current = false; reopen.current(); }
    const timer = present ? window.setInterval(() => tell(true), 20_000) : 0;
    return () => { window.clearInterval(timer); tell(false); };
  }, [present, plugin]);
  useEffect(() => { if (!link?.until) return; const timer = setInterval(() => setNow(Date.now()), 5_000); return () => clearInterval(timer); }, [link?.until]);

  const locked = status.state === 'running' && link?.state === 'ready' && link.until != null && link.until <= now;
  const note = status.state === 'opening' ? status.phase === 'confirm' ? isRemote ? '아래 확인에서 열기를 누르면 시작됩니다' : 'MoonerADE 확인 창에서 열기를 누르면 시작됩니다' : status.phase === 'connect' ? '서버에 연결하는 중' : '시작하는 중'
    : locked ? isRemote ? '잠겨 있습니다. 키를 누르면 확인을 묻습니다' : '잠겨 있습니다. 키를 누르면 MoonerADE 확인 창이 열립니다' : null;
  return <>
    <div ref={host} className="xterm-host" />
    {prompt && <div className="console-term-note" data-tone={prompt === 'wrong' ? 'warn' : undefined}>{prompt === 'saved'
      ? <button type="button" className="primary" onClick={() => { if (run.current) void send({ op: 'password', run: run.current })?.catch(() => {}); setPrompt(null); term.current?.focus(); }}>저장된 비밀번호 입력</button>
      : <span>저장된 비밀번호가 맞지 않습니다. 플러그인 설정에서 바꿀 수 있습니다</span>}</div>}
    {note && <div className="console-term-note" data-tone={locked ? 'warn' : undefined}>{status.state === 'opening' && <span className="icon-spin" aria-hidden="true" />}<span>{note}</span></div>}
  </>;
}
