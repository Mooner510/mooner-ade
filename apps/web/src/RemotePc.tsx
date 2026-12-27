import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Icon, IconButton } from './Icon';
import { errorText } from './errors';
import { QrCode } from './PluginSettings';
import { Modal } from './views';

// "다른 PC에 접속": opens the ADE of another PC of the same account in a window of its own (docs/REMOTE_UI.md, PC ↔ PC). The desktop app
// does the work (apps/desktop/src/remote.js); this dialog signs in, lists the account's PCs, asks one to connect (a phone paired there scans
// the QR code shown here) or pairs from the link its owner made there, and opens one.
// scope 'peer': message only (docs/AGENT_BUS.md). This PC keeps the link up by itself, with no window; `link` says how it is doing.
type Scope = 'view' | 'control' | 'peer';
// auto: the user's phone, paired with both PCs, introduced them (remote-circle.js): there is nothing to set up, only to open.
// gate 'bus': that PC's remote access is off and it takes message links only. bus: a control pairing that keeps a message link too.
type Host = { hostId: string; name: string; platform: string; online: boolean; gate?: 'bus'; paired: boolean; scope: Scope | null; auto?: boolean; bus?: boolean; keyChanged: boolean; inAccount: boolean; canRequest?: boolean; link?: 'connecting' | 'open' | 'ended' | null; linkReason?: string };
type Asking = { hostId: string; link: string };
type RemoteState = { available: boolean; hubHost: string | null; signedIn: boolean; account: string | null; open: string[]; asking?: Asking | null };
export type RemoteBridge = {
  state(): Promise<RemoteState>; signInStart(): Promise<{ userCode: string | null; expiresAt: number; signedIn?: boolean }>; signInWait(): Promise<{ account: string }>; signInCancel(): Promise<void>; signOut(): Promise<void>;
  hosts(): Promise<Host[]>; pair(link: string): Promise<{ hostId: string; name: string; scope: Scope }>; requestStart(hostId: string, scope?: Scope): Promise<Asking>; requestWait(): Promise<{ hostId: string; name: string; scope: Scope }>; requestLeave?(): Promise<void>; requestCancel(): Promise<void>;
  forget(hostId: string): Promise<void>; open(hostId: string): Promise<{ reused: boolean }>; busKeep?(hostId: string, on: boolean): Promise<{ bus: boolean }>;
};
export const remoteBridge = () => (window as unknown as { adeDesktop?: { remote?: RemoteBridge } }).adeDesktop?.remote;
const platformName = (platform: string) => ({ darwin: 'macOS', win32: 'Windows', linux: 'Linux' } as Record<string, string>)[platform] ?? platform;

const Callout = ({ tone, children }: { tone: 'error' | 'info'; children: ReactNode }) => <div className="plugin-callout" data-tone={tone} role={tone === 'error' ? 'alert' : undefined}><Icon name={tone === 'error' ? 'alert' : 'info'} size={15} /><div className="plugin-callout-text">{children}</div></div>;

export function RemotePcDialog({ onClose }: { onClose(): void }) {
  const bridge = remoteBridge()!;
  const [state, setState] = useState<RemoteState | null>(null), [hosts, setHosts] = useState<Host[] | null>(null), [error, setError] = useState('');
  // signing: a sign-in waiting in the browser; code: the code to type there (null when the browser comes back by itself).
  const [signing, setSigning] = useState(false), [code, setCode] = useState<string | null>(null), [link, setLink] = useState(''), [busy, setBusy] = useState('');
  const [asking, setAsking] = useState<Asking | null>(null);
  const alive = useRef(true);
  // Closing the dialog ends a sign-in, but not a connection request: that waits on (the phone may need a while) and a
  // notification says how it ended. An older desktop app without requestLeave withdraws it as before.
  useEffect(() => () => {
    alive.current = false; void bridge.signInCancel().catch(() => {});
    void (bridge.requestLeave ? bridge.requestLeave() : bridge.requestCancel?.())?.catch(() => {});
  }, [bridge]);
  const run = useCallback(async <T,>(what: string, work: () => Promise<T>): Promise<T | undefined> => {
    setError(''); setBusy(what);
    try { return await work(); } catch (cause) { if (alive.current) setError(errorText(cause)); return undefined; } finally { if (alive.current) setBusy(''); }
  }, []);
  const load = useCallback(async () => {
    const next = await run('load', () => bridge.state());
    if (!next || !alive.current) return;
    setState(next);
    if (next.signedIn) { const list = await run('load', () => bridge.hosts()); if (list && alive.current) setHosts(list); }
    return next;
  }, [bridge, run]);
  // Waits for the answer to the request this app is making (started here, or before the dialog was last closed).
  const waitAnswer = useCallback(async (started: Asking) => {
    setAsking(started);
    try { await bridge.requestWait().catch((error: { code?: string }) => { if (error.code !== 'CANCELLED') throw error; }); } finally { if (alive.current) setAsking(null); }
    await load();
  }, [bridge, load]);
  useEffect(() => { void load().then(next => { if (next?.asking) void run('request', () => waitAnswer(next.asking!)); }); }, [load, run, waitAnswer]);

  const signIn = () => void run('sign-in', async () => {
    const started = await bridge.signInStart();
    // This PC is on the account already (its remote access): no browser.
    if (started.signedIn) { await load(); return; }
    setSigning(true); setCode(started.userCode);
    try { await bridge.signInWait(); } finally { if (alive.current) { setSigning(false); setCode(null); } }
    await load();
  });
  const pair = () => void run('pair', async () => { await bridge.pair(link); setLink(''); await load(); });
  const open = (host: Host) => void run(`open-${host.hostId}`, async () => { await bridge.open(host.hostId); onClose(); });
  // Asking without a link: a phone paired there with control scans the QR code this dialog shows.
  const request = (host: Host, scope?: Scope) => void run('request', async () => waitAnswer(await bridge.requestStart(host.hostId, scope)));
  const forget = (host: Host) => void run('forget', async () => { await bridge.forget(host.hostId); await load(); });
  // A PC paired with control keeps a message link: its agents and this PC's talk with its remote access off too.
  const busKeep = (host: Host, on: boolean) => void run(`bus-${host.hostId}`, async () => { await bridge.busKeep!(host.hostId, on); await load(); });

  const working = Boolean(busy), apart = hosts?.some(host => !host.paired) ?? false;
  return <Modal onClose={onClose} className="remote-pc" labelledBy="remote-pc-title" region="다른 PC에 접속">
    <header><h2 id="remote-pc-title"><Icon name="laptop" /> 다른 PC에 접속</h2><IconButton icon="x" label="닫기" onClick={onClose} /></header>
    <div className="remote-pc-body">
      {state && !state.available && <Callout tone="error">Hub 주소가 올바르지 않습니다.</Callout>}
      {state?.available && !state.signedIn && <div className="remote-pc-card">
        <p className="plugin-muted">같은 계정으로 로그인한 PC의 무너에이드를 이 PC에서 엽니다.</p>
        {signing ? <>
          {code ? <>
            <p className="plugin-muted">브라우저에 아래 코드를 입력하고 승인하세요.</p>
            <p className="remote-pc-code" aria-live="polite">{code}</p>
          </> : <p className="plugin-muted" aria-live="polite">브라우저에서 로그인하고 승인하세요.</p>}
          <button type="button" className="plugin-button" onClick={() => void bridge.signInCancel()}>취소</button>
        </> : <button type="button" className="plugin-button primary" disabled={working} aria-busy={busy === 'sign-in' || undefined} onClick={signIn}>{busy === 'sign-in' ? <span className="plugin-spinner" aria-hidden="true" /> : <Icon name="person" />}로그인</button>}
      </div>}
      {state?.signedIn && <>
        <div className="remote-pc-account">
          <span><Icon name="person" size={14} /><strong>{state.account}</strong></span>
          <button type="button" className="plugin-button" disabled={working} onClick={() => void run('sign-out', async () => { await bridge.signOut(); setHosts(null); await load(); })}>로그아웃</button>
        </div>
        {hosts && !hosts.length && <div className="plugin-empty"><Icon name="laptop" size={24} /><p>이 계정에 켜진 PC가 없습니다. 접속할 PC에서 원격 접속을 켜세요.</p></div>}
        {!hosts && !error && <div className="plugin-empty"><span className="plugin-spinner" aria-hidden="true" /><p>PC 목록을 불러오는 중…</p></div>}
        {apart && <p className="plugin-muted">폰 앱을 한 번 열면 폰과 페어링한 PC끼리 자동으로 연결됩니다.</p>}
        {Boolean(hosts?.length) && <ul className="plugin-list remote-pc-list" aria-label="내 PC">
          {hosts!.map(host => <li key={host.hostId}>
            <div className="remote-pc-host">
              <span className="plugin-mark"><Icon name="laptop" size={18} /></span>
              <span className="plugin-row-text">
                <span className="plugin-row-name"><strong>{host.name}</strong>
                  <span className="plugin-pill" data-tone={host.online ? 'ok' : undefined}><i aria-hidden="true" />{!host.online ? '꺼짐' : host.gate === 'bus' ? '메시지만 받음' : '켜짐'}</span></span>
                <span className="remote-pc-tags">
                  <span className="plugin-tag">{platformName(host.platform)}</span>
                  {host.auto ? null : host.paired ? <span className="plugin-tag">{host.scope === 'control' ? '제어' : host.scope === 'peer' ? '메시지 전용' : '보기만'}</span> : <span className="plugin-tag" data-tone="warn">연결 필요</span>}
                  {host.paired && !host.auto && (host.scope === 'peer' || host.bus) && <span className="plugin-tag" data-tone={host.link === 'open' ? 'ok' : host.link === 'ended' ? 'warn' : undefined} title={host.linkReason || undefined}>{host.link === 'open' ? '연결됨' : host.link === 'ended' ? '끊김' : '연결 중'}</span>}
                </span>
              </span>
              <span className="remote-pc-actions">
                {host.paired && (!host.auto || host.keyChanged) && <button type="button" className="plugin-button" onClick={() => forget(host)} disabled={working}>연결 해제</button>}
                {!host.paired && host.canRequest && asking?.hostId !== host.hostId && <>
                  <button type="button" className="plugin-button" disabled={working || !host.online || host.gate === 'bus'} title="AI 에이전트끼리 메시지만 주고받습니다" onClick={() => request(host, 'peer')}>메시지만</button>
                  <button type="button" className="plugin-button primary" disabled={working || !host.online || host.gate === 'bus'} onClick={() => request(host)}>연결 요청</button>
                </>}
                {asking?.hostId === host.hostId && <button type="button" className="plugin-button" onClick={() => void bridge.requestCancel()}>취소</button>}
                {host.paired && !host.auto && host.scope === 'control' && bridge.busKeep && <button type="button" className="plugin-button" disabled={working || (!host.bus && (!host.online || host.gate === 'bus' || host.keyChanged))} aria-busy={busy === `bus-${host.hostId}` || undefined}
                  title={host.bus ? undefined : '원격 접속을 꺼도 AI 에이전트끼리 메시지를 주고받습니다'} onClick={() => busKeep(host, !host.bus)}>{busy === `bus-${host.hostId}` && <span className="plugin-spinner" aria-hidden="true" />}{host.bus ? '메시지 연결 끊기' : '메시지 연결'}</button>}
                {host.paired && (host.auto || host.scope !== 'peer') && <button type="button" className="plugin-button primary" disabled={working || !host.online || host.gate === 'bus' || host.keyChanged} aria-busy={busy === `open-${host.hostId}` || undefined} onClick={() => open(host)}>{busy === `open-${host.hostId}` && <span className="plugin-spinner" aria-hidden="true" />}접속</button>}
              </span>
            </div>
            {host.keyChanged && <Callout tone="error">키가 바뀌었습니다. 연결을 해제하고 다시 연결하세요.</Callout>}
            {asking?.hostId === host.hostId && <div className="remote-pc-asking">
              <QrCode text={asking.link} label="폰 앱으로 스캔하세요" size={180} />
              <p className="plugin-muted" aria-live="polite">그 PC에 연결된 폰 앱으로 스캔하세요. 창을 닫아도 요청은 이어집니다.</p>
            </div>}
          </li>)}
        </ul>}
        {(apart || !hosts?.some(host => host.auto)) && <section className="plugin-token" aria-label="새 PC 연결">
          <label htmlFor="remote-pc-link">연결할 PC에서 만든 링크</label>
          <div className="plugin-token-row">
            <input id="remote-pc-link" value={link} placeholder="moonerade://pair?…" spellCheck={false} autoComplete="off" onChange={event => setLink(event.target.value)} />
            <button type="button" className="plugin-button primary" disabled={!link.trim() || working} aria-busy={busy === 'pair' || undefined} onClick={pair}>{busy === 'pair' ? <><span className="plugin-spinner" aria-hidden="true" />그 PC에서 승인하세요…</> : '연결 요청'}</button>
          </div>
        </section>}
      </>}
      {error && <Callout tone="error">{error}</Callout>}
    </div>
  </Modal>;
}
