import { appKey, appKeyDefs, appKeysOf, combosOverlap, defaultKeys, keymaps, showAppKey, type Keymap } from './shortcuts';
import { createContext, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { api } from './api';
import { edgeHaptic, haptic, hapticSupported, hapticTarget } from './haptic';
import { agentNames, chatStatusLayout, defaultSettings, restoreDefaultSettings, statusLayout, terminalFontStack, usageHue, type McpTrust, type Settings } from './Editor';
import { APP_THEMES, themeById, type ThemeId } from './themes';
import { dialogYRange, windowBarHeight } from './window-chrome';
import { accountDetail, accountIcon, chatItemView, chatStatusDefs, chatStatusLabels, type AgentAccount, type AgentAccounts, type CacheTtl } from './ChatStatus';
import { AgentDefaults, useAgentSettings, type AgentSettingsApi } from './AgentDefaults';
import { AccountsSettings } from './AccountRotation';
import { chatKey, chatKeyDefs, comboOf, emptyState, hideableModes, permissionLabel, showCombo, validCombo } from './chat-model';
import { chatKeyGroup } from './chat-key-guide';
import { Icon, IconButton, type IconName } from './Icon';
import { HubSignIn, PluginSettings, canListRemotePlugins, pluginsBridge, usePluginUpdateCount, usePluginsState } from './PluginSettings';
import { useShells } from './shells';
import { CliUpdateRow } from './ClaudeUpdateNotice';
import { useMissingAgents } from './installed-agents';
import { Dropdown, Modal } from './views';
import { playSound, soundIds, sounds } from './sound';
import { installedTerminalFonts, monoFontDropdownOptions } from './terminal-fonts';
import { useFeedback } from './feedback-store';
import { feedbackEffort, feedbackModelId, submitModeNote, submitModeText } from './feedback-model';
import { AI_EFFORTS, AI_MODELS } from './FeedbackPanel';
import { graphColor, javaHash } from './git-graph';
import { usageMeterCatalog, type UsageProvider } from './usage-meters';
import { accentChoices } from './Setup';
import { trustLabel } from './mcp-trust';
import { countdownPositionOptions, updatesBridge, useUpdatePrefs, type CountdownPosition, type PreBuildStatus } from './AppUpdate';
import { ApiError, call, remoteClient } from './transport';
import { setSwipeOpenChoice, useMobile, useSwipeOpenChoice } from './mobile';
import { Advanced, Group, Row, lookHover, queryHit, settingsQuery } from './settings-rows';
import { deskHere } from './desk/store';
import { OrchestratorSettings } from './desk/Versions';
import { OrchestrationSection } from './orchestration/OrchSettings';
import { orchSettingsHere } from './orchestration/remote';
import { useOrchOn } from './orchestration/store';
export { lookHover };

type Desktop = { setZoom(percent: number): void; appInfo(): Promise<{ version: string; dev?: boolean }>; checkUpdate(): Promise<string>; getSystemCa(): Promise<boolean>; setSystemCa(on: boolean): Promise<boolean>; getLoginStart(): Promise<boolean | null>; setLoginStart(on: boolean): Promise<boolean | null> };
const desktop = () => (window as unknown as { adeDesktop?: Partial<Desktop> }).adeDesktop;

// Whether feedback can be sent right now: the remote-access plugin reports the login it would submit with.
function FeedbackAvailabilityRow() {
  const { available, loaded, error } = useFeedback(true);
  const kind = !loaded ? 'checking' : error || !available?.ok ? 'off' : available.mode === 'anonymous' ? 'anonymous' : 'account', note = loaded && !error ? submitModeNote(available) : '';
  return <Row title="제출 방식" hint="원격 접속에 로그인했으면 그 계정으로, 아니면 익명으로 개발자에게 전달됩니다.">
    <span className="feedback-mode-wrap">
      <span className={`feedback-mode ${kind}`}><Icon name={kind === 'account' ? 'person' : kind === 'off' ? 'alert' : 'info'} size={14} />{!loaded ? '확인 중…' : error || submitModeText(available)}</span>
      {note && <small>{note}</small>}
    </span>
  </Row>;
}

type RemoteAppUpdate = { current: string; supported: boolean; latest: string | null; staged: string | null };
type RemotePluginUpdate = { id: string; name: string; version: string | null; latest: string | null; available: boolean; status: string; error: string | null; expected: object; self: boolean };

// What the PC answered last time, kept on this device and shown at once on the next open (the answer takes a round trip through the relay, and the PC may
// ask GitHub), then replaced by the fresh one. One entry per PC name.
type UpdateCache = { pc: RemoteAppUpdate | null; plugins: RemotePluginUpdate[] };
const updateCacheKey = () => `ade-pc-update:${hello?.host?.name ?? ''}`;
const noUpdateCache = (): UpdateCache => ({ pc: null, plugins: [] });
const readUpdateCache = (): UpdateCache => {
  try { const value = JSON.parse(localStorage.getItem(updateCacheKey()) ?? 'null'); return value && typeof value === 'object' ? { pc: value.pc ?? null, plugins: Array.isArray(value.plugins) ? value.plugins : [] } : noUpdateCache(); } catch { return noUpdateCache(); }
};
const writeUpdateCache = (value: UpdateCache) => { try { localStorage.setItem(updateCacheKey(), JSON.stringify(value)); } catch { /* private mode: nothing to keep */ } };

// On a remote device: the PC's MoonerADE update, and (an older PC without `plugins/list`) the plugin updates; otherwise those are on the plugin page.
// Installed without anyone at the PC (updater.js remoteUpdate, plugin-core.js appAction).
function RemoteUpdates() {
  const [kept] = useState(readUpdateCache), [pc, setPc] = useState<RemoteAppUpdate | null>(kept.pc), [plugins, setPlugins] = useState<RemotePluginUpdate[]>(kept.plugins);
  const [working, setWorking] = useState(''), [note, setNote] = useState(''), [reasons, setReasons] = useState(''), [checking, setChecking] = useState(true);
  const latest = useRef<UpdateCache>(kept);
  // The two asks are independent: each shows as it answers, and a failed plugin check says so instead of leaving the rows out.
  const load = () => {
    setChecking(true); setNote('');
    const keep = (part: Partial<UpdateCache>) => { latest.current = { ...latest.current, ...part }; writeUpdateCache(latest.current); };
    const asked = [
      call<RemoteAppUpdate>('app/update-status').then(value => { setPc(value); keep({ pc: value }); }, (error: Error) => setNote(error.message)),
      can('plugins/update-status') && !canListRemotePlugins() ? call<{ plugins: RemotePluginUpdate[] }>('plugins/update-status').then(value => { setPlugins(value.plugins); keep({ plugins: value.plugins }); }, (error: Error) => setNote(previous => previous || `플러그인 업데이트를 확인하지 못했습니다. ${error.message}`)) : Promise.resolve()
    ];
    void Promise.all(asked).finally(() => setChecking(false));
  };
  useEffect(load, []);
  const run = (key: string, task: () => Promise<void>) => { setWorking(key); setNote(''); void task().catch((error: Error) => setNote(error.message)).finally(() => setWorking('')); };
  // The PC answers as soon as the install starts; the download, the countdown and the restart then show over this screen (AppUpdate.tsx).
  const updateApp = (force: boolean) => run('app', async () => {
    const result = await call<{ busy: boolean; version: string; reasons?: string; started?: boolean }>('app/update', { force });
    setReasons(result.busy ? result.reasons ?? '' : '');
    if (!result.busy) setNote(`v${result.version} 버전을 내려받고 있습니다. 설치가 끝나면 30초 뒤 PC의 앱을 다시 시작합니다.`);
  });
  const next = pc?.staged ?? pc?.latest;
  return <>
    <Row title="PC 버전" hint={note || (checking && !pc ? '확인 중…' : undefined)}><span>{pc?.current ?? '—'}</span></Row>
    {pc?.supported && <Row title="PC 업데이트" hint={reasons ? `지금 업데이트하면 중단됩니다. ${reasons.replace(/\n/g, ' ')}` : next ? `v${next}` : '최신 버전입니다.'}>
      {reasons
        ? <><button type="button" disabled={Boolean(working)} onClick={() => setReasons('')}>취소</button><button type="button" className="primary" disabled={Boolean(working)} onClick={() => updateApp(true)}>중단하고 업데이트</button></>
        : next ? <button type="button" className="primary" disabled={Boolean(working)} onClick={() => updateApp(false)}>{working === 'app' ? '업데이트 중…' : '업데이트'}</button>
        : <button type="button" disabled={Boolean(working) || checking} onClick={load}><Icon name="refresh" />{checking ? '확인 중…' : '다시 확인'}</button>}
    </Row>}
    {plugins.filter(plugin => plugin.available).map(plugin => <Row key={plugin.id} title={plugin.name} hint={plugin.self && remoteClient !== 'phone' ? '폰에서 업데이트할 수 있습니다.' : `${plugin.version ?? ''} → ${plugin.latest ?? ''}`}>
      {/* The remote-access plugin itself only from a phone: it restarts, and the PC goes back to the old one unless the new one reaches the Hub. */}
      {(!plugin.self || remoteClient === 'phone') && <button type="button" disabled={Boolean(working)} onClick={() => run(plugin.id, async () => {
        try {
          const result = await call<{ message: string | null }>('plugins/update', { id: plugin.id, expected: plugin.expected });
          setNote(result.message ?? `${plugin.name} 업데이트를 마쳤습니다.`);
          load();
        } catch (error) {
          if (!plugin.self || (error as ApiError).code !== 'REMOTE_DISCONNECTED') throw error;
          setNote('원격 접속을 다시 시작합니다. 잠시 뒤 다시 연결됩니다.');
        }
      })}>{working === plugin.id ? '업데이트 중…' : '업데이트'}</button>}
    </Row>)}
    {/* Plugins the PC could not check are not "up to date": one line with the PC's reason (e.g. its Hub list could not be read). */}
    {(() => { const unchecked = plugins.filter(plugin => !plugin.available && plugin.status === 'error' && plugin.error); return unchecked.length > 0 && <Row title="플러그인 업데이트" hint={unchecked[0].error!}><span>{unchecked.map(plugin => plugin.name).join(', ')} 확인 못 함</span></Row>; })()}
  </>;
}

// "따라갈 브랜치" under the update switches: empty, the update check takes the releases (beta ones with the beta setting), and on a pre-beta build
// it takes the newest release even if older, which is the way back; a branch of this repository, it takes that branch's newest build instead,
// under the same switches (with the automatic update, downloaded without asking and applied with the countdown restart once no running work
// would be cut off). Only on the PC itself.
const preReason = (pre: PreBuildStatus | null) => !pre ? '확인 중…'
  : pre.state === 'available' ? `지금 받을 빌드: v${pre.version}.`
  : pre.state === 'switch' ? `지금 받을 빌드: v${pre.version}(지금보다 낮은 버전, 브랜치를 옮김).`
  : pre.state === 'none' ? `${pre.branch ?? ''} 브랜치의 빌드가 아직 없습니다.`
  : pre.state === 'older' ? `이 브랜치의 최신 빌드(v${pre.version})를 쓰고 있습니다.`
  : pre.state === 'unsupported' ? '설치된 앱에서만 쓸 수 있습니다.' : `확인하지 못했습니다${pre.message ? `: ${pre.message}` : ''}`;
const BRANCH_NAME = /^[A-Za-z0-9._/-]{1,100}$/;
const PRE_VERSION = /^\d+\.\d+\.\d+-[0-9A-Za-z]+\.pre\.\d+$/;
function BranchRow({ prefs }: { prefs: { detect: boolean; auto: boolean } | null }) {
  const bridge = updatesBridge();
  const [pre, setPre] = useState<PreBuildStatus | null>(null), [branch, setBranch] = useState(''), [ready, setReady] = useState(false), [failed, setFailed] = useState('');
  const saved = useRef<string | null>(null);
  const wanted = branch.trim(), valid = !wanted || BRANCH_NAME.test(wanted);
  // First look: the branch saved (the field starts with it), or the releases.
  useEffect(() => {
    void bridge?.preBuildStatus?.().then(value => { saved.current = value?.follow ?? ''; setBranch(saved.current); setPre(value); setReady(true); }, () => setReady(true));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Typing saves the branch once the typing stops, and looks it up.
  useEffect(() => {
    if (!ready || !valid || !bridge?.setPreFollow) return;
    const timer = setTimeout(() => {
      setFailed('');
      // Only a change is saved (saving looks for an update at once); the field coming back to the saved name just looks it up again.
      const save = wanted === saved.current ? Promise.resolve() : bridge.setPreFollow!(wanted || null).then(() => { saved.current = wanted; });
      void save.then(() => bridge.preBuildStatus?.(wanted || undefined)).then(value => setPre(value ?? null), (error: Error) => setFailed(error.message));
    }, 700);
    return () => clearTimeout(timer);
  }, [wanted]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!bridge?.preBuildStatus || !bridge.setPreFollow) return null;
  const how = !prefs?.detect ? '새 업데이트 감지가 꺼져 있어 확인하지 않습니다.' : prefs.auto ? '새 빌드는 묻지 않고 받아서, 진행 중인 작업이 없을 때 다시 시작해 적용합니다.' : '새 빌드가 나오면 받을지 묻습니다.';
  const hint = !valid ? '브랜치 이름은 영문, 숫자와 . _ / - 만 씁니다.'
    : failed ? `저장하지 못했습니다: ${failed}`
    : !wanted ? `비워 두면 정식 배포된 버전만 받습니다.${pre && PRE_VERSION.test(pre.current) ? ` 지금은 pre-beta 빌드(v${pre.current})라서 다음 확인 때 최신 정식 버전으로 돌아갑니다(지금보다 낮을 수 있음).` : ''}`
    : `이 저장소 ${wanted} 브랜치의 최신 빌드를 받습니다(아직 검토하지 않은 빌드, master가 아니면 Windows만). ${preReason(pre)} ${how} 비우면 정식 버전으로 돌아갑니다.`;
  return <Row title="따라갈 브랜치" hint={hint}>
    <input type="text" style={{ width: 200 }} value={branch} placeholder="비우면 정식 버전" maxLength={100} spellCheck={false} aria-label="따라갈 브랜치" onChange={event => { setPre(null); setBranch(event.target.value); }} />
  </Row>;
}

function AboutSettings() {
  const [version, setVersion] = useState(''), [checking, setChecking] = useState(false), [systemCa, setSystemCa] = useState<boolean | null>(null), [loginStart, setLoginStart] = useState<boolean | null>(null);
  const hubState = usePluginsState();
  useEffect(() => { void desktop()?.appInfo?.().then(info => { setVersion(info.dev ? `${info.version} (dev)` : info.version); }, () => {}); void desktop()?.getSystemCa?.().then(setSystemCa, () => {}); void desktop()?.getLoginStart?.().then(setLoginStart, () => {}); }, []);
  // The PC's update settings: the same rows here and on a remote device (`app/update-prefs`), which changes them on the PC.
  const { prefs, editable, saving, change } = useUpdatePrefs();
  const canCheck = typeof desktop()?.checkUpdate === 'function';
  const locked = !editable || saving;
  return <>
    {!isRemote && <Row title="현재 버전"><span>{version || '—'}</span></Row>}
    {isRemote && can('app/update-status') && <RemoteUpdates />}
    {prefs && <Row title="새 업데이트 감지" hint="새 버전이 나오면 알리고 지금 업데이트할지 묻습니다.">
      <input type="checkbox" role="switch" aria-label="새 업데이트 감지" checked={prefs.detect} disabled={locked} onChange={event => change({ detect: event.target.checked })} />
    </Row>}
    {prefs && <Row title="자동 업데이트" hint={`새 버전을 묻지 않고 받아서 설치합니다. 진행 중인 작업이 끝나면 30초 뒤 다시 시작합니다.${prefs.detect ? '' : ' 새 업데이트 감지를 켜야 쓸 수 있습니다.'}`}>
      <input type="checkbox" role="switch" aria-label="자동 업데이트" checked={prefs.detect && prefs.auto} disabled={locked || !prefs.detect} onChange={event => change({ auto: event.target.checked })} />
    </Row>}
    {prefs && <Row title="베타 업데이트 받기" hint="정식 버전이 아닌 개발 버전도 받습니다. 정식 버전보다 불안정할 수 있습니다.">
      <input type="checkbox" role="switch" aria-label="베타 업데이트 받기" checked={prefs.beta} disabled={locked} onChange={event => change({ beta: event.target.checked })} />
    </Row>}
    {!isRemote && <BranchRow prefs={prefs} />}
    {prefs && <Row title="업데이트 카운트다운 위치" hint="업데이트로 다시 시작하기 전 카운트다운을 표시할 위치입니다.">
      <Dropdown label="업데이트 카운트다운 위치" value={prefs.countdownPosition} options={countdownPositionOptions} locked={!editable ? 'PC에서 바꿀 수 있습니다' : saving ? '저장 중…' : undefined} onChange={value => change({ countdownPosition: value as CountdownPosition })} />
    </Row>}
    {loginStart !== null && <Row title="PC 시작 시 자동 실행" hint={`이 PC에 로그인하면 무너에이드가 저절로 켜집니다. ${/Windows/.test(navigator.userAgent) ? '직접 종료하지 않았는데 꺼졌을 때도 다시 켭니다. ' : ''}로그인하기 전에는 켜지지 않으며, 관리자 권한이나 비밀번호는 필요 없습니다.`}>
      <input type="checkbox" role="switch" aria-label="PC 시작 시 자동 실행" checked={loginStart} onChange={event => { const next = event.target.checked; setLoginStart(next); void desktop()!.setLoginStart!(next).then(setLoginStart, () => setLoginStart(!next)); }} />
    </Row>}
    {systemCa !== null && <Row title="시스템 인증서 신뢰" hint="회사 등 HTTPS를 검사하는 네트워크에서 Hub에 연결하지 못할 때(‘fetch failed’) 켭니다. Hub로 가는 모든 연결(로그인, 마켓, 플러그인, 피드백)이 운영체제가 신뢰하는 인증서를 함께 신뢰하며, 바꾸면 앱을 다시 시작해야 적용됩니다.">
      <input type="checkbox" role="switch" aria-label="시스템 인증서 신뢰" checked={systemCa} onChange={event => { const next = event.target.checked; setSystemCa(next); void desktop()!.setSystemCa!(next).then(setSystemCa, () => setSystemCa(!next)); }} />
    </Row>}
    {canCheck && <Row title="업데이트 확인" hint="GitHub 최신 릴리스와 비교하고, 새 버전이 있으면 지금 업데이트할지 묻습니다.">
      <button type="button" disabled={checking} onClick={() => { setChecking(true); void desktop()!.checkUpdate!().finally(() => { setChecking(false); }); }}><Icon name="refresh" />{checking ? '확인 중…' : '지금 확인'}</button>
    </Row>}
    <HubSignIn hub={hubState?.hub} bridge={pluginsBridge()} />
  </>;
}

import { sections, settingsSections, visibleSections, PHONE_HIDDEN, REMOTE_HIDDEN, type Section } from './settings-sections';
export { settingsSections, type Section };

// Wipes every setting, so it lives at the bottom of 정보 (not in the nav a thumb can hit) and asks once more.
function ResetAll({ onReset }: { onReset(): void }) {
  const [ask, setAsk] = useState(false);
  return <Row title="모든 설정 초기화" hint="모든 설정을 기본값으로 되돌립니다. 테마와 시작 안내 기록은 유지되고, 되돌릴 수 없습니다.">
    {ask ? <>
      <button type="button" className="plugin-button primary danger" onClick={() => { onReset(); setAsk(false); }}>정말 초기화</button>
      <button type="button" onClick={() => setAsk(false)}>취소</button>
    </> : <button type="button" onClick={() => setAsk(true)}><Icon name="refresh" size={13} />기본값으로</button>}
  </Row>;
}

type AiTab = 'common' | 'accounts' | 'claude' | 'codex' | 'grok';
const aiTabs: { id: AiTab; label: string; icon: IconName }[] = [
  { id: 'common', label: '공용', icon: 'settings' },
  { id: 'accounts', label: '여러 계정', icon: 'people' },
  { id: 'claude', label: agentNames.claude, icon: 'claude' },
  { id: 'codex', label: agentNames.codex, icon: 'codex' },
  { id: 'grok', label: agentNames.grok, icon: 'grok' }
];
import { statusLabels } from './status-labels';
import { can, closeRemote, dataSaverChoice, hello, isRemote, openDeviceSettings, setDataSaver } from './transport';
import { saveSettingsHere } from './remote-settings';
export { statusLabels };
const statusHints: Record<string, string> = {
  claudeusage: '5시간/주간 한도 사용률. Claude Code 로그인 정보로 조회합니다. 선택한 창이 이 에이전트일 때만 나타납니다.',
  codexusage: '5시간/주간 한도 사용률. Codex ChatGPT 로그인 또는 최근 세션 기록으로 조회합니다. 선택한 창이 이 에이전트일 때만 나타납니다.',
  grokusage: '플랜의 기간별 한도 사용률. grok usage로 조회하므로 터미널에서 grok login을 해 두어야 합니다. 선택한 창이 이 에이전트일 때만 나타납니다.'
};
// Words that find an item through the settings search even though the row itself no longer spells them out.
const statusKeywords: Record<string, string> = {
  claudeusage: '5시간 주간 한도 모양 막대 알약 색 갱신 주기', codexusage: '5시간 주간 한도 모양 막대 알약 색 갱신 주기', grokusage: '주간 한도 모양 막대 알약 색 갱신 주기',
  cpu: '갱신 주기', memory: '갱신 주기', clock: '12시간제 오전 오후 초', wakatime: '작업 시간 기록 API 키'
};

// How each item looks in the real status bar, with sample values; shown under the item's name so its meaning is clear at a glance.
const usageSamples: Record<UsageProvider, [string, string, number][]> = {
  claude: [['session', '5h', 23], ['weekly', '주', 41], ['fable', 'FB', 8], ['credit', '크레딧', 15]],
  codex: [['session', '5h', 8], ['weekly', '주', 17], ['credit', '크레딧', 40]],
  grok: [['weekly', '주', 8]]
};
export function statusSamples(settings: Settings): Record<string, ReactNode> {
  const usage = (provider: UsageProvider) => {
    const on = settings.usageShown[provider];
    const windows = usageSamples[provider].filter(([id]) => on.includes(id) && !(provider === 'claude' && id === 'session' && !settings.claudeSession));
    return <span className="stat usage" data-usage-style={settings.usageStyle}><Icon name={provider} size={13} />
      {windows.length ? windows.map(([id, key, percent]) => <span key={id} className={`usage-window ${settings.usageColors ? 'graded' : ''}`} style={settings.usageColors ? { '--usage-hue': usageHue(percent) } as CSSProperties : undefined}><small className={id === 'fable' ? 'fable' : undefined}>{key}</small>{percent}%<i style={{ width: `${percent}%` }} /></span>) : <small>표시 없음</small>}
    </span>;
  };
  const time = new Date(2025, 0, 1, 14, 32, 8).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: settings.clockSeconds ? '2-digit' : undefined, hour12: settings.clock12h });
  return {
    connection: <span className="conn"><Icon name="wifi" size={13} />연결 끊김</span>,
    path: <span className="stat"><Icon name="folder" size={13} />~/projects/my-app</span>,
    branch: <span className="stat"><Icon name="branch" size={13} />main</span>,
    cpu: <span className="stat">12%</span>,
    memory: <span className="stat">6.4GB</span>,
    claudeusage: usage('claude'),
    codexusage: usage('codex'),
    grokusage: usage('grok'),
    wakatime: <span className="stat"><Icon name="clock" size={13} />2시간 14분</span>,
    clock: <span className="stat"><Icon name="clock" size={13} />{time}</span>,
    readiness: <span className="stat"><Icon name="info" size={13} /></span>
  };
}

type Side = 'left' | 'right';
// Two columns mirror the status bar; rows drag within and across them, and Alt+arrows do the same from the keyboard.
// `chat` edits the chat tab's status line instead: same drag layout, plus a color / icon / format override per item.
const sampleChat = { ...emptyState(), model: 'claude-sonnet-4-5', sessionId: '0f3a9c21-0000', contextTokens: 52_000, costUsd: 0.42, turns: 6, durationMs: 185_000, tokens: { input: 48_000, output: 6_200, cacheRead: 120_000, cacheCreate: 3_000 } };
// Switches, numbers and choices for the bar items that have their own options. Each ⚙ panel lists only what changes that item.
function StatusOpt({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return <div className="status-opt"><span><strong>{title}</strong>{hint && <small>{hint}</small>}</span><span className="setting-control">{children}</span></div>;
}
function StatusLayoutEditor({ settings, onChange, chat = false, onSection }: { settings: Settings; onChange(settings: Settings): void; chat?: boolean; onSection?(section: Section): void }) {
  const query = useContext(settingsQuery);
  const layout = chat ? chatStatusLayout(settings) : statusLayout(settings), items = chat ? settings.chatStatusItems : settings.statusItems, shown = new Set(items);
  const keys_ = chat ? { items: 'chatStatusItems', left: 'chatStatusLeft', right: 'chatStatusRight' } as const : { items: 'statusItems', left: 'statusLeft', right: 'statusRight' } as const;
  const labels = chat ? chatStatusLabels : statusLabels, base = statusSamples(settings);
  const sample = (id: string) => { const view = chat ? chatItemView(id, { state: sampleChat }) : null; return chat ? <span className="stat" style={{ color: view?.color }}>{view?.text}{view?.extra && ` ${view.extra.text}`}</span> : base[id]; };
  const [dragging, setDragging] = useState(''), [drop, setDrop] = useState<{ side: Side; index: number } | null>(null), [openId, setOpenId] = useState('');
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => onChange({ ...settings, [key]: value });
  const sw = (key: 'usageColors' | 'claudeSession' | 'clock12h' | 'clockSeconds', label: string) =>
    <input type="checkbox" role="switch" aria-label={label} checked={settings[key]} onChange={event => set(key, event.target.checked)} />;
  const num = (key: 'systemRefresh' | 'usageRefresh', min: number, max: number, step: number, label: string) =>
    <input type="number" aria-label={label} min={min} max={max} step={step} value={settings[key]} onChange={event => { const value = Number(event.target.value); if (Number.isFinite(value) && value >= min && value <= max && Number.isInteger(value)) set(key, value); }} />;
  const usagePanel = (provider: UsageProvider) => <>
    <p className="status-opt-note">{statusHints[`${provider}usage`]}</p>
    <div className="status-opt stacked"><span><strong>표시할 한도</strong><small>계정에 제공되는 한도만 나타납니다. 사용량 상세에는 영향이 없습니다.</small></span><UsageMeterChips provider={provider} settings={settings} onChange={onChange} /></div>
    {provider === 'claude' && <StatusOpt title="5시간 한도가 있는 플랜" hint="Ultra처럼 5시간 한도가 없으면 끄세요. 사용량 상세에서도 숨겨집니다.">{sw('claudeSession', '5시간 한도가 있는 플랜')}</StatusOpt>}
    <StatusOpt title="숫자 모양" hint="막대는 숫자 아래 줄, 알약은 둥근 칸입니다. 모든 사용량에 같이 적용됩니다.">
      <Dropdown label="사용량 모양" value={settings.usageStyle} options={[{ value: 'bar', label: '막대' }, { value: 'text', label: '알약' }]} onChange={value => set('usageStyle', value as Settings['usageStyle'])} />
    </StatusOpt>
    <StatusOpt title="사용률 색" hint="초록 → 노랑 → 빨강으로 바꿉니다. 끄면 80% 이상만 경고색입니다. 모든 사용량에 같이 적용됩니다.">{sw('usageColors', '사용률 색')}</StatusOpt>
    <StatusOpt title="갱신 주기 (초)" hint="60–600초. 조용할 때는 조회 결과를 3분간 재사용합니다. 응답이 끝나면 그 계정을 한 번 다시 읽습니다.">{num('usageRefresh', 60, 600, 10, '사용량 갱신 주기')}</StatusOpt>
  </>;
  const systemPanel = <StatusOpt title="갱신 주기 (초)" hint="2–60초. 창이 보일 때만 조회합니다. CPU와 메모리에 같이 적용됩니다.">{num('systemRefresh', 2, 60, 1, 'CPU/메모리 갱신 주기')}</StatusOpt>;
  const panels: Record<string, ReactNode> = {
    claudeusage: usagePanel('claude'), codexusage: usagePanel('codex'), grokusage: usagePanel('grok'), cpu: systemPanel, memory: systemPanel,
    clock: <>
      <StatusOpt title="12시간제" hint="오전/오후로 표시합니다.">{sw('clock12h', '12시간제 시계')}</StatusOpt>
      <StatusOpt title="초 표시" hint="켜면 1초마다 갱신합니다.">{sw('clockSeconds', '시계에 초 표시')}</StatusOpt>
    </>,
    wakatime: <>
      <StatusOpt title="작업 시간 기록" hint="끄면 WakaTime에 기록하지 않아 이 항목도 나타나지 않습니다.">
        <input type="checkbox" role="switch" aria-label="작업 시간 기록" checked={settings.wakatime} onChange={event => onChange({ ...settings, wakatime: event.target.checked, statusItems: event.target.checked && !settings.statusItems.includes('wakatime') ? [...settings.statusItems, 'wakatime'] : settings.statusItems })} />
      </StatusOpt>
      {onSection && <StatusOpt title="API 키와 AI 작업 집계" hint="WakaTime 설정에서 정합니다."><button type="button" onClick={() => onSection('wakatime')}>WakaTime 설정 열기</button></StatusOpt>}
    </>
  };
  const options = (id: string) => panels[id] ?? null;
  const place =(id: string, side: Side, index: number) => {
    const next = { left: layout.left.filter(item => item !== id), right: layout.right.filter(item => item !== id) };
    const from = layout[side].indexOf(id);
    next[side].splice(from >= 0 && from < index ? index - 1 : index, 0, id);
    onChange({ ...settings, [keys_.left]: next.left, [keys_.right]: next.right });
  };
  const toggle = (id: string, on: boolean) => onChange({ ...settings, [keys_.items]: on ? [...items.filter(item => item !== id), id] : items.filter(item => item !== id) });
  const over = (event: DragEvent, side: Side, index: number) => {
    if (!dragging) return;
    event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move';
    if (drop?.side !== side || drop.index !== index) { hapticTarget(`bar:${side}:${index}`); setDrop({ side, index }); }
  };
  const finish = (event: DragEvent) => { event.preventDefault(); event.stopPropagation(); if (dragging && drop) { place(dragging, drop.side, drop.index); haptic('generic'); } setDragging(''); setDrop(null); };
  const keys = (event: KeyboardEvent, id: string, side: Side, index: number) => {
    if (!event.altKey) return;
    const other: Side = side === 'left' ? 'right' : 'left';
    const target = ({ ArrowUp: [side, Math.max(0, index - 1)], ArrowDown: [side, Math.min(layout[side].length, index + 2)], ArrowLeft: side === 'right' ? [other, layout.left.length] : null, ArrowRight: side === 'left' ? [other, 0] : null } as Record<string, [Side, number] | null>)[event.key];
    if (!target) return;
    event.preventDefault(); place(id, ...target);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-status-item="${chat ? "chat:" : ""}${id}"]`)?.focus());
  };
  const column = (side: Side) => <section className={`status-column ${drop?.side === side ? 'drop-target' : ''}`} aria-label={side === 'left' ? '왼쪽' : '오른쪽'}
    onDragOver={event => over(event, side, layout[side].length)} onDrop={finish}>
    <h4>{side === 'left' ? '왼쪽' : '오른쪽'}</h4>
    <ul>{layout[side].map((id, index) => {
      const marker = drop?.side === side && dragging !== id ? drop.index === index ? 'drop-before' : drop.index === index + 1 && index === layout[side].length - 1 ? 'drop-after' : '' : '';
      // The bar's rows stay short: what an item reads from is explained inside its ⚙ panel. The chat line has no panel, so its hints stay under the sample.
      const hint = id === 'wakatime' && !settings.wakatime ? 'WakaTime 작업 시간 기록을 켜야 표시됩니다.' : chat ? chatStatusDefs[id]?.hint : undefined;
      if (!queryHit(query, `${labels[id] ?? id} ${hint ?? ''} ${chat ? '' : statusHints[id] ?? ''} ${chat ? '' : statusKeywords[id] ?? ''}`)) return null;
      const panel = chat ? null : options(id), expanded = Boolean(panel) && openId === id, name = labels[id] ?? id;
      return <li key={id} data-status-item={`${chat ? 'chat:' : ''}${id}`} tabIndex={0} className={`setting-hit ${shown.has(id) || (chat && id === 'share') ? '' : 'off'} ${dragging === id ? 'dragging' : ''} ${expanded ? 'open' : ''} ${marker}`}
        onDragOver={event => { const box = event.currentTarget.getBoundingClientRect(); over(event, side, event.clientY < box.top + box.height / 2 ? index : index + 1); }}
        onDrop={finish} onKeyDown={event => keys(event, id, side, index)}>
        <div className="status-row" draggable
          onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', id); setDragging(id); }}
          onDragEnd={() => { setDragging(''); setDrop(null); }}>
          <Icon name="grip" size={14} />
          <span className="status-name"><strong>{name}</strong><span className="statusbar status-sample" aria-hidden="true">{sample(id)}</span>{hint && <small>{hint}</small>}</span>
          {panel && <button type="button" className="status-gear" aria-label={`${name} 설정`} title="설정" aria-expanded={expanded} aria-controls={`status-options-${id}`} onClick={() => setOpenId(expanded ? '' : id)}><Icon name="settings" size={14} /></button>}
          <span className="setting-control"><input type="checkbox" role="switch" aria-label={`${name} 표시`} checked={shown.has(id) || (chat && id === 'share')} disabled={chat && id === 'share'} title={chat && id === 'share' ? '플랜/API 키 구분 상시 표시' : undefined} onChange={event => toggle(id, event.target.checked)} /></span>
        </div>
        {expanded && <div className="status-options" id={`status-options-${id}`} role="group" aria-label={`${name} 설정`}>{panel}</div>}
      </li>;
    })}</ul>
  </section>;
  const defaults = chat ? chatStatusLayout(defaultSettings) : statusLayout(defaultSettings);
  const isDefault = JSON.stringify([layout, [...items].sort()]) === JSON.stringify([defaults, [...defaultSettings[keys_.items]].sort()]) && (!chat || !settings.chatStatusSeparator);
  return <div className="setting-block">
    <div className="status-intro">
      <p className="setting-note">항목을 끌어 위치와 순서를 정하고, 스위치로 켜고 끕니다. {!chat && <>톱니바퀴(<Icon name="settings" size={12} />)가 있는 항목은 표시 방식을 따로 정할 수 있습니다. </>}키보드는 Alt+화살표.{!chat && ' 창이 좁으면 CPU/메모리 → 시계/WakaTime → Codex/Grok 사용량 순으로 접혀 하단 상태바 오른쪽 끝의 …(더 보기) 메뉴로 들어갑니다. 경로, 브랜치, Claude 사용량은 끝까지 남습니다.'}</p>
      <button className="set-btn" disabled={isDefault} onClick={() => onChange({ ...settings, [keys_.left]: defaultSettings[keys_.left], [keys_.right]: defaultSettings[keys_.right], [keys_.items]: defaultSettings[keys_.items], ...(chat && { chatStatusSeparator: '' }) })}><Icon name="refresh" size={13} />기본값으로</button>
    </div>
    {chat && <Row title="항목 구분자" hint="항목 사이에 넣을 문자입니다 (최대 8자, 비우면 간격만).">
      <input type="text" maxLength={8} value={settings.chatStatusSeparator} aria-label="항목 구분자" onChange={event => onChange({ ...settings, chatStatusSeparator: event.target.value })} /></Row>}
    <div className="status-layout">{column('left')}{column('right')}</div>
    {chat && <p className="setting-note">모델은 계열마다, 컨텍스트는 사용률에 따라 색이 달라집니다. 브랜치, 사용량, 시계는 ‘하단 상태바’ 탭에서 설정합니다.</p>}
  </div>;
}

type WakaTimeStatus = { enabled: boolean; cli: string | null; lastSent: number; lastError: string | null; apiKey: string; apiUrl: string; today: string };
function WakaTimeSettings({ settings, set, onChange }: { settings: Settings; set<K extends keyof Settings>(key: K, value: Settings[K]): void; onChange(settings: Settings): void }) {
  const [status, setStatus] = useState<WakaTimeStatus | null>(null);
  const [apiKey, setApiKey] = useState(''), [apiUrl, setApiUrl] = useState<string | null>(null), [message, setMessage] = useState('');
  const load = () => api<WakaTimeStatus>('wakatime/status').then(setStatus, () => {});
  useEffect(() => {
    // The server refreshes today's total every five minutes; this only picks up the last send and errors.
    void load(); const timer = setInterval(() => { if (!document.hidden) void load(); }, 30_000);
    return () => clearInterval(timer);
  }, [settings.wakatime]);
  const save = (input: { apiKey?: string; apiUrl?: string }) => api('wakatime/config', input).then(() => { setMessage('저장했습니다.'); setApiKey(''); setApiUrl(null); void load(); }, (error: Error) => setMessage(error.message));
  return <>
    <p className="setting-note">API 키와 주소는 ~/.wakatime.cfg에 저장되어 다른 WakaTime 플러그인과 공유되며, 대시보드에는 MoonerADE로 표시됩니다.</p>
    <Row title="작업 시간 기록" hint="파일 전환·편집·저장, 터미널 입력, 채팅 전송을 기록합니다.">
      {/* Turning recording on also puts today's total in the status bar; it can be hidden again below. */}
      <input type="checkbox" role="switch" aria-label="작업 시간 기록" checked={settings.wakatime} onChange={event => onChange({ ...settings, wakatime: event.target.checked, statusItems: event.target.checked && !settings.statusItems.includes('wakatime') ? [...settings.statusItems, 'wakatime'] : settings.statusItems })} />
    </Row>
    {settings.wakatime && <>
      <Row title="상태바에 오늘 기록 표시" hint="하단 상태바에 오늘 WakaTime에 기록된 시간을 표시합니다."><input type="checkbox" role="switch" aria-label="상태바에 오늘 기록 표시" checked={settings.statusItems.includes('wakatime')} onChange={event => set('statusItems', event.target.checked ? [...settings.statusItems, 'wakatime'] : settings.statusItems.filter(item => item !== 'wakatime'))} /></Row>
      <Row title="AI 작업 줄 수 집계" hint="에이전트 대화 기록을 읽어 AI가 바꾼 줄 수를 WakaTime에 보냅니다. 기록이 많으면 CPU를 많이 써서 15분에 한 번만 읽고, 기본은 꺼져 있습니다."><input type="checkbox" role="switch" aria-label="AI 작업 줄 수 집계" checked={settings.wakatimeAiSync} onChange={event => set('wakatimeAiSync', event.target.checked)} /></Row>
    </>}
    {status && <>
      <Row title="wakatime-cli" hint={status.cli ?? 'WakaTime 플러그인을 하나 설치하거나 wakatime-cli를 PATH에 두세요.'}><span>{status.cli ? '찾음' : '없음'}</span></Row>
      {status.cli && <>
        <Row title="API 키" hint={status.apiKey ? `현재 ${status.apiKey}` : 'wakatime.com/settings/api-key 에서 발급받으세요.'}>
          <input type="password" value={apiKey} placeholder="waka_…" autoComplete="off" aria-label="API 키" onChange={event => setApiKey(event.target.value)} />
          <button disabled={!apiKey.trim()} onClick={() => void save({ apiKey })}>저장</button>
        </Row>
        <Row title="API 주소" hint="Wakapi 등 자체 서버를 쓸 때만 입력합니다. 비우면 wakatime.com을 씁니다.">
          <input type="text" value={apiUrl ?? status.apiUrl} placeholder="https://api.wakatime.com/api/v1" maxLength={512} aria-label="API 주소" onChange={event => setApiUrl(event.target.value)} />
          <button disabled={apiUrl === null || apiUrl === status.apiUrl} onClick={() => void save({ apiUrl: apiUrl!.trim() })}>저장</button>
        </Row>
        {message && <p className="setting-note">{message}</p>}
      </>}
      {settings.wakatime && <>
        <Row title="오늘 기록된 시간" hint="이 컴퓨터의 모든 에디터를 합친 시간입니다."><span>{status.today || '—'}</span></Row>
        <Row title="마지막 전송" hint={status.lastError ?? undefined}><span>{status.lastSent ? new Date(status.lastSent).toLocaleTimeString() : '아직 없음'}</span></Row>
      </>}
    </>}
  </>;
}

// The accounts chat mode can run this agent on: subscription logins (signed in here or with the CLI itself, it is the same) and API keys (agent-accounts.js). Settings picks which one a
// new chat starts on; every chat then keeps its own and switches only from its own status bar. Secrets stay on the local server (sealed with the
// OS keychain in the app); a key only ever comes back as its last four characters.
type KeyAgent = 'claude' | 'codex';
type Discovered = { source: string; kind: 'login-dir' | 'env-key' | 'env-token'; path: string; email?: string; plan?: string; org?: string; hint?: string; registered: boolean; action: 'import' | null };
type LoginRun = { id: string; agent: KeyAgent; state: 'waiting' | 'done' | 'failed'; url: string | null; output: string; error: string | null; account: AgentAccount & { renewed?: boolean } | null };
const keySources: Record<KeyAgent, { placeholder: string; where: string; login: string | null }> = {
  claude: { placeholder: 'sk-ant-…', where: 'console.anthropic.com의 API Keys', login: 'Claude 구독 계정' },
  codex: { placeholder: 'sk-…', where: 'platform.openai.com의 API keys', login: 'ChatGPT 계정' },
};
const foundWord: Record<Discovered['kind'], string> = { 'login-dir': '설정 폴더', 'env-key': '환경 변수 키', 'env-token': '환경 변수 토큰' };
function ChatAuthSettings({ agent }: { agent: KeyAgent }) {
  const [status, setStatus] = useState<AgentAccounts | null>(null), [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [adding, setAdding] = useState(false), [key, setKey] = useState(''), [keyLabel, setKeyLabel] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; label: string } | null>(null);
  const [found, setFound] = useState<Discovered[] | null>(null), [finding, setFinding] = useState(false);
  const [login, setLogin] = useState<LoginRun | null>(null), [code, setCode] = useState('');
  const source = keySources[agent], entry = status?.agents[agent], use = status?.use?.[agent] ?? {};
  const setMessage = (text: string) => setNote(text ? { text } : null);
  const fail = (error: Error) => setNote({ text: error.message, error: true });
  const reload = () => api<AgentAccounts>('agent-accounts/status').then(setStatus, fail);
  // A remote device only reads the list (agent-accounts/status): adding, changing and finding accounts is on the PC (docs/REMOTE_UI.md), so no ask goes out for them.
  const find = () => { if (isRemote) return; setFinding(true); void api<Discovered[]>('agent-accounts/discover', { agent }).then(setFound, fail).finally(() => setFinding(false)); };
  useEffect(() => { setFound(null); setLogin(null); setAdding(false); void reload(); find(); }, [agent]); // eslint-disable-line react-hooks/exhaustive-deps
  // The sign-in runs in the CLI on the server; the page follows it until the browser is done.
  useEffect(() => {
    if (!login || login.state !== 'waiting') return;
    const timer = setInterval(() => void api<LoginRun>('agent-accounts/login-status', { id: login.id }).then(next => {
      if (next.state === 'done') {
        setLogin(null); setMessage(next.account?.renewed ? `${next.account.label} 계정에 다시 로그인했습니다.` : `${next.account?.label ?? '계정'}을(를) 추가했습니다.`); void reload(); find();
        // A subscription token cannot read its own e-mail (no profile access): the new account asks for a name right away instead of staying "구독 계정".
        if (next.account && !next.account.hint && !next.account.label.includes('@')) { setRenaming({ id: next.account.id, label: next.account.label }); setNote({ text: `${next.account.label}의 이메일은 읽을 수 없습니다. 다른 계정과 구별할 이름을 정해 주세요.` }); }
      } else setLogin(next);
    }, () => {}), 1500);
    return () => clearInterval(timer);
  }, [login?.id, login?.state]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = (route: string, input: Record<string, unknown>, done: string) => api(route, { agent, ...input }).then(() => { setMessage(done); return reload(); }, fail);
  const addKey = () => void api<AgentAccount>('agent-accounts/add-key', { agent, key, label: keyLabel || undefined }).then(added => { setKey(''); setKeyLabel(''); setAdding(false); setMessage(`${added.label}을(를) 추가했습니다.`); void reload(); find(); }, fail);
  const startLogin = (hint?: string) => void api<LoginRun>('agent-accounts/login-start', { agent, ...(hint && { hint }) }).then(run => { setLogin(run); setCode(''); setMessage(''); if (run.url) window.open(run.url, '_blank', 'noopener'); }, fail);
  // Removing asks once in the row itself; chats on it are not moved: each asks for another account at its next message.
  const [confirming, setConfirming] = useState<string | null>(null);
  const remove = (account: AgentAccount) => { setConfirming(null); void act('agent-accounts/remove', { id: account.id, force: true }, '지웠습니다.').then(find); };
  const importFound = (item: Discovered) => void api<AgentAccount>('agent-accounts/import', { agent, source: item.source }).then(added => { setMessage(`${added.label}을(를) 추가했습니다.`); void reload(); find(); }, fail);
  const saveName = (id: string) => { if (!renaming?.label.trim()) return; void act('agent-accounts/update', { id, label: renaming.label }, '이름을 바꿨습니다.'); setRenaming(null); };
  // Signing in with the CLI itself adds an account too: the open page follows it (the server tells every window when the list changes).
  useEffect(() => { const again = () => { void reload(); }; const names = ['ade-accounts-changed', 'ade-agent-settings-changed']; for (const name of names) window.addEventListener(name, again); return () => { for (const name of names) window.removeEventListener(name, again); }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // The chosen account is the terminal's too. While it is not, the page says why; after a sign-out there it stays so until the user asks.
  const choose = (id: string) => void api<AgentAccounts>('agent-accounts/default', { agent, id }).then(next => { setMessage(next.agents[agent as 'claude'].terminal?.id === id ? '새 채팅과 터미널이 이 계정을 씁니다.' : '새 채팅부터 이 계정으로 시작합니다.'); void reload(); }, fail);
  const terminalAt = entry?.accounts.find(account => account.id === entry.terminal?.id);
  const terminalNote = !entry?.terminal || entry.terminal.id === entry.defaultId || entry.accounts.find(account => account.id === entry.defaultId)?.kind === 'env' ? '' : entry.terminal.note ?? (terminalAt ? `터미널은 지금 ${terminalAt.label} 계정을 씁니다.` : '터미널의 CLI는 로그아웃되어 있습니다.');
  const accountsList = entry?.accounts ?? [], editable = !isRemote || can('agent-accounts/default');
  return <>
    <h4 className="setting-group">계정</h4>
    <Row title="기본 계정" hint={`새 채팅과 터미널의 ${agentNames[agent]}가 이 계정을 씁니다. 터미널에서 다른 계정으로 로그인하면 여기도 그 계정으로 바뀝니다. 열려 있는 채팅은 쓰던 계정을 유지하고, 채팅마다 상태바에서 따로 바꿀 수 있습니다.`}>
      {entry && !editable && <span>{accountsList.find(account => account.id === entry.defaultId)?.label ?? ''}</span>}
      {entry && editable && accountsList.length > 0 && <Dropdown label={`${agentNames[agent]} 기본 계정`} value={entry.defaultId ?? ''}
        options={[...(entry.defaultId ? [] : [{ value: '', label: '계정을 고르세요', hint: '지금은 이 PC에 설정된 대로 시작합니다' }]), ...accountsList.map(account => ({ value: account.id, label: account.label, hint: accountDetail(account) }))]}
        onChange={value => value && choose(value)} />}
    </Row>
    {entry && accountsList.length > 0 && terminalNote && <p className="setting-note account-terminal" role="status"><span>{terminalNote}</span>
      {!entry.terminal?.note && editable && entry.defaultId && <button type="button" className="set-btn" onClick={() => choose(entry.defaultId!)}>터미널에도 적용</button>}</p>}
    {entry && !accountsList.length && <p className="account-empty">등록된 계정이 없습니다. 여기서 추가하거나 터미널의 CLI에서 로그인하면 자동으로 추가됩니다.</p>}
    <div className="account-list" role="list" aria-label={`${agentNames[agent]} 계정`}>
      {accountsList.map(account => <div key={account.id} role="listitem" className="account-item">
        <span className="icon material-symbols-outlined account-icon" aria-hidden="true">{accountIcon[account.kind] ?? 'person'}</span>
        {renaming?.id === account.id
          ? <span className="account-rename-row">
              <input className="account-rename" value={renaming.label} autoFocus placeholder="계정 이름 (예: 이메일)" aria-label="계정 이름" maxLength={60} onFocus={event => event.currentTarget.select()} onChange={event => setRenaming({ id: account.id, label: event.target.value })}
                onKeyDown={event => { if (event.key === 'Escape') setRenaming(null); if (event.key === 'Enter') saveName(account.id); }} />
              <button type="button" className="set-btn primary" disabled={!renaming.label.trim()} onClick={() => saveName(account.id)}>저장</button>
              <button type="button" className="set-btn" onClick={() => setRenaming(null)}>취소</button>
            </span>
          : <span className="account-text"><strong>{account.label}</strong><small>{account.locked ? '키체인 잠김' : accountDetail(account) || ' '}</small></span>}
        {account.signedOut && !isRemote && account.kind !== 'env' && source.login && <button type="button" className="set-btn" disabled={login?.state === 'waiting'} onClick={() => startLogin(account.identity?.email)}>다시 로그인</button>}
        {entry?.defaultId === account.id && <span className="account-badge">기본</span>}
        {entry?.terminal?.id === account.id && entry.defaultId !== account.id && <span className="account-badge muted">터미널</span>}
        {(use[account.id] ?? 0) > 0 && <span className="account-badge muted">채팅 {use[account.id]}</span>}
        {!isRemote && <>
          {account.kind !== 'key' && !account.signedOut && <IconButton icon="refresh" label="계정 정보 다시 읽기" onClick={() => void act('agent-accounts/refresh', { id: account.id }, '계정 정보를 다시 읽었습니다.')} />}
          <IconButton icon="edit" label="이름 바꾸기" onClick={() => setRenaming({ id: account.id, label: account.label })} />
          <IconButton icon="x" label="지우기" onClick={() => setConfirming(account.id)} />
        </>}
        {confirming === account.id && <span className="account-confirm" role="alert">
          {(use[account.id] ?? 0) > 0 ? `채팅 ${use[account.id]}개가 쓰는 중` : '지울까요?'}
          <button type="button" className="set-btn danger" onClick={() => remove(account)}>지우기</button>
          <button type="button" className="set-btn" onClick={() => setConfirming(null)}>취소</button>
        </span>}
      </div>)}
    </div>
    {isRemote && <p className="setting-note">계정을 추가하거나 바꾸는 일은 PC에서 합니다. 채팅마다 쓰는 계정은 채팅 상태바에서 바꿀 수 있습니다.</p>}
    {!isRemote && <div className="account-actions">
      {source.login && <button type="button" className="set-btn" disabled={login?.state === 'waiting'} onClick={() => startLogin()}><span className="icon material-symbols-outlined" aria-hidden="true">add</span>{source.login} 추가</button>}
      <button type="button" className="set-btn" onClick={() => setAdding(!adding)} aria-expanded={adding}><span className="icon material-symbols-outlined" aria-hidden="true">key</span>API 키 추가</button>
    </div>}
    {adding && <Row title="API 키" hint={`${source.where}에서 발급받으세요. 끝 4자리만 표시합니다.`}>
      <input value={keyLabel} placeholder="이름 (선택)" maxLength={60} aria-label="키 이름" onChange={event => setKeyLabel(event.target.value)} />
      <input type="password" value={key} placeholder={source.placeholder} autoComplete="off" spellCheck={false} aria-label={`${agentNames[agent]} API 키`}
        onChange={event => setKey(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && key.trim()) addKey(); }} />
      <button disabled={!key.trim()} onClick={addKey}>추가</button>
    </Row>}
    {note && <p className={`account-message${note.error ? ' error' : ''}`} role="status"><span className="icon material-symbols-outlined" aria-hidden="true">{note.error ? 'error' : 'check_circle'}</span><span>{note.text}</span></p>}
    {login && <div className="account-login" data-state={login.state} role="status">
      <div className="account-login-head">
        <span className="icon material-symbols-outlined account-login-icon" aria-hidden="true">{login.state === 'waiting' ? 'progress_activity' : 'error'}</span>
        <span className="account-text">
          <strong>{login.state === 'waiting' ? '브라우저에서 로그인을 마치세요' : '로그인하지 못했습니다'}</strong>
          <small>{login.state === 'waiting' ? '로그인할 계정으로 승인하면 이 목록에 자동으로 추가됩니다. 이미 있는 계정이면 그 계정의 로그인을 새로 바꿉니다.' : login.error || '다시 시도하세요.'}</small>
        </span>
      </div>
      {login.state === 'waiting' && <>
        <div className="account-login-row">
          {login.url && <button type="button" className="set-btn primary" onClick={() => window.open(login.url!, '_blank', 'noopener')}><span className="icon material-symbols-outlined" aria-hidden="true">open_in_new</span>브라우저 열기</button>}
          <input value={code} placeholder="브라우저가 보여 주는 코드 (필요할 때만)" aria-label="로그인 코드" onChange={event => setCode(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter' && code.trim()) void api<LoginRun>('agent-accounts/login-input', { id: login.id, text: code }).then(next => { setLogin(next); setCode(''); }, fail); }} />
          <button type="button" className="set-btn" onClick={() => void api('agent-accounts/login-cancel', { id: login.id }).finally(() => setLogin(null))}>로그인 취소</button>
        </div>
        {login.error && <small className="err">{login.error}</small>}
      </>}
      {login.state !== 'waiting' && <div className="account-login-row end"><button type="button" className="set-btn" onClick={() => setLogin(null)}>닫기</button></div>}
    </div>}
    {!isRemote && <div className="account-found">
      <div className="account-found-head"><strong>이 PC에서 찾은 계정</strong><IconButton icon="refresh" label="다시 찾기" busy={finding} onClick={find} /></div>
      {found && !found.length && <p className="account-empty">이 PC에서 찾은 계정이 없습니다.</p>}
      {found?.map(item => <div key={item.source} className="account-item">
        <span className="icon material-symbols-outlined account-icon" aria-hidden="true">{item.kind.startsWith('env') ? 'key' : 'folder'}</span>
        <span className="account-text"><strong>{item.email || item.hint && `${item.path} ${'•'.repeat(4)}${item.hint}` || item.path || foundWord[item.kind]}</strong><small>{[foundWord[item.kind], item.org, item.plan, item.kind === 'login-dir' ? item.path : ''].filter(Boolean).join(', ')}</small></span>
        {item.registered ? <span className="account-badge done"><span className="icon material-symbols-outlined" aria-hidden="true">check</span>등록됨</span>
          : item.action && <button type="button" className="set-btn" onClick={() => importFound(item)}>추가</button>}
      </div>)}
    </div>}
    {agent === 'claude' && (!isRemote || can('agent-accounts/cache-ttl')) && <Row title="프롬프트 캐시 유지 시간" hint="자동이면 API 키는 5분, 구독 로그인은 1시간입니다. 1시간은 캐시 쓰기 요금이 입력의 2배(5분은 1.25배)지만 오래 쉬었다 이어도 캐시를 씁니다. 터미널의 Claude Code에도 같이 적용됩니다.">
      {status && <Dropdown label="프롬프트 캐시 유지 시간" value={status.cacheTtl ?? 'auto'}
        options={[{ value: 'auto', label: '자동' }, { value: '5m', label: '5분 강제' }, { value: '1h', label: '1시간 강제' }]}
        onChange={value => void api<AgentAccounts>('agent-accounts/cache-ttl', { cacheTtl: value as CacheTtl }).then(setStatus, fail)} />}
    </Row>}
    {status?.storage === 'file' && <p className="setting-note">키체인을 쓸 수 없어 키를 이 PC의 파일(본인만 읽기)에 저장합니다.</p>}
    {status?.locked && <p className="setting-note">키체인이 잠겨 있어 키를 읽지 못했습니다. 잠금을 푼 뒤 다시 여세요.</p>}
    {status?.recovered && <p className="setting-note">저장된 계정 파일을 읽지 못해 새로 시작했습니다. 원래 파일은 {status.recovered}로 보관해 두었습니다.</p>}
  </>;
}

function ShellSetting({ settings, set }: { settings: Settings; set<K extends keyof Settings>(key: K, value: Settings[K]): void }) {
  const list = useShells();
  const auto = list?.shells.find(item => item.id === list.default);
  const saved = settings.terminalShell && list && !list.shells.some(item => item.id === settings.terminalShell);
  return <Row title="기본 셸" hint={`새 터미널에 쓸 셸입니다. 이미 열린 터미널은 그대로입니다.${saved ? ' 저장된 셸이 이 컴퓨터에 없어 자동 선택을 씁니다.' : ''}${list && !list.shells.some(item => item.id === 'pwsh') && list.shells.some(item => item.id === 'powershell') ? ' PowerShell 7은 winget install Microsoft.PowerShell 로 설치할 수 있습니다.' : ''}`}>
    <Dropdown label="기본 셸" value={saved ? '' : settings.terminalShell}
      options={[{ value: '', label: `자동${auto ? ` (${auto.label})` : ''}` }, ...(list?.shells ?? []).map(item => ({ value: item.id, label: item.label }))]}
      onChange={value => set('terminalShell', value)} />
  </Row>;
}

// What the approval card's "이 도구 신뢰" / "이 MCP 신뢰" added: allowed without asking until removed here. (Codex asks MCP tools through its own question, which names no server, so it has none.)
// Claude Code's are the allow rules of its own settings, whoever added them; one ADE kept itself before that is listed until it is taken away.
function McpTrustList({ provider, settings, onChange, shared }: { provider: 'claude' | 'grok'; settings: Settings; onChange(settings: Settings): void; shared: AgentSettingsApi }) {
  const own = settings.mcpTrust[provider], rules = provider === 'claude' ? shared.values?.claude.trusted ?? [] : [], same = (a: McpTrust, b: McpTrust) => a.server === b.server && a.tool === b.tool;
  const list = [...rules, ...own.filter(entry => !rules.some(rule => same(rule, entry)))];
  const drop = (entry: McpTrust) => { if (rules.some(rule => same(rule, entry))) shared.trust(entry, false); if (own.some(item => same(item, entry))) onChange({ ...settings, mcpTrust: { ...settings.mcpTrust, [provider]: own.filter(item => !same(item, entry)) } }); };
  if (!list.length) return <p className="setting-note">신뢰한 MCP가 없습니다. 승인 카드에서 허용 옆 ▾ 메뉴의 "이 도구 신뢰"나 "이 MCP 신뢰"를 고르면 여기에 추가됩니다.</p>;
  return <>{list.map(entry => <Row key={`${entry.server}\0${entry.tool ?? ''}`} title={entry.server} hint={entry.tool ?? '모든 도구'}>
    <button type="button" onClick={() => drop(entry)} aria-label={`${trustLabel(entry)} 신뢰 해제`}>해제</button>
  </Row>)}</>;
}
function UsageMeterChips({ provider, settings, onChange }: { provider: UsageProvider; settings: Settings; onChange(settings: Settings): void }) {
  const catalog = usageMeterCatalog[provider], selected = settings.usageShown[provider];
  const setMeter = (id: string, on: boolean) => onChange({ ...settings, usageShown: { ...settings.usageShown, [provider]: catalog.map(item => item.id).filter(item => item === id ? on : selected.includes(item)) } });
  return <div className="usage-meter-grid" role="group" aria-label="상태바 사용량 항목">
    {catalog.map(({ id, label }) => <label key={id}>
      <input type="checkbox" checked={selected.includes(id)} onChange={event => setMeter(id, event.target.checked)} />
      <span>{label}</span>
    </label>)}
  </div>;
}
function UsageMeters({ provider, settings, onChange }: { provider: UsageProvider; settings: Settings; onChange(settings: Settings): void }) {
  return <Row title="상태바에 표시" hint="선택한 항목 중 계정에 제공되는 사용량을 표시합니다. 사용량 상세는 이 선택의 영향을 받지 않습니다.">
    <UsageMeterChips provider={provider} settings={settings} onChange={onChange} />
  </Row>;
}

// The Git tool window: the same switches as its Graph Options / View Options menus and Branches pane gear, plus what has no menu there.
function GitSettings({ settings, set }: { settings: Settings; set<K extends keyof Settings>(key: K, value: Settings[K]): void }) {
  type Flag = { [K in keyof Settings]-?: Settings[K] extends boolean ? K : never }[keyof Settings];
  const flag = (key: Flag, label: string) => <input type="checkbox" role="switch" aria-label={label} checked={settings[key] as boolean} onChange={event => set(key, event.target.checked as never)} />;
  const num = (key: 'gitLogLimit' | 'gitLogHeight' | 'gitSaturation' | 'gitBrightness', min: number, max: number, step = 1) =>
    <input type="number" min={min} max={max} step={step} value={settings[key]} onChange={event => { const value = Number(event.target.value); if (Number.isInteger(value) && value >= min && value <= max) set(key, value); }} />;
  const column = (id: string) => settings.gitColumns.includes(id);
  const setColumn = (id: string, on: boolean) => set('gitColumns', ['author', 'date', 'hash'].filter(item => item === id ? on : settings.gitColumns.includes(item)));
  const sample = [10, 25, 40, 55, 70].map(id => graphColor(javaHash(`branch-${id}`), settings.gitSaturation / 100, settings.gitBrightness / 100) ?? 'var(--muted)');
  return <>
    <Group title="Git 패널">
      <p className="setting-note">상단의 Git 버튼({'+/−'} 줄 수 표시)이나 단축키로 아래에서 올라오는 커밋 그래프를 엽니다. 그래프와 메뉴는 IntelliJ의 Git 로그와 같은 규칙을 따릅니다.</p>
      <Row title="터미널 영역에 고정 (Dock)" hint="켜면 패널이 터미널을 밀어 올리고(IntelliJ의 Dock), 끄면 터미널 위에 떠서 크기를 바꾸지 않습니다.">{flag('gitLogDock', '터미널 영역에 고정')}</Row>
      <Row title="패널 높이" hint="위쪽 경계를 끌어서도 바꿀 수 있고, 더블클릭하면 화면 절반으로 넓힙니다. (120–2000px)">{num('gitLogHeight', 120, 2000, 10)}</Row>
      <Row title="불러올 커밋 수" hint="처음에 읽는 커밋 수입니다. 목록 끝의 ‘더 불러오기’로 늘릴 수 있습니다. (1000–50000)">{num('gitLogLimit', 1000, 50000, 1000)}</Row>
    </Group>
    <Group title="그래프">
      <Row title="정렬" hint="커밋 날짜순: 위상 순서를 지키며 커밋 날짜로 정렬합니다(기본). 위상 정렬: 머지로 들어온 커밋을 머지 커밋 바로 아래에 먼저 보여 줍니다.">
        <Dropdown label="정렬" value={settings.gitSort} options={[{ value: 'date', label: '커밋 날짜순' }, { value: 'topo', label: '위상 정렬' }]} onChange={value => set('gitSort', value as Settings['gitSort'])} /></Row>
      <Row title="머지 선형화" hint="들어온 커밋을 리베이스한 것처럼 메인 브랜치 커밋 위에 보여 줍니다.">{flag('gitLinear', '머지 선형화')}</Row>
      <Row title="첫 부모만" hint="머지 커밋에서 첫 번째 부모만 따라갑니다.">{flag('gitFirstParent', '첫 부모만')}</Row>
      <Row title="머지 커밋 숨기기">{flag('gitNoMerges', '머지 커밋 숨기기')}</Row>
      <Row title="긴 선" hint="끄면 30행 이상 이어지는 선을 양 끝의 화살표로 줄입니다. 화살표를 누르면 반대쪽 끝으로 이동합니다.">{flag('gitLongEdges', '긴 선')}</Row>
      <Row title="선 색 채도" hint={`브랜치 색은 브랜치 이름으로 정해집니다. 채도 (0–100, 기본 60)`}>{num('gitSaturation', 0, 100)}<span className="git-swatches">{sample.map((color, index) => <i key={index} style={{ background: color }} />)}</span></Row>
      <Row title="선 색 밝기" hint="밝기 (20–100, 기본 85)">{num('gitBrightness', 20, 100)}</Row>
    </Group>
    <Group title="표시">
      <Row title="참조 간결하게 보기" hint="로컬 브랜치와 추적하는 원격 브랜치를 한 라벨로 묶어 첫 이름만 보여 줍니다.">{flag('gitCompactRefs', '참조 간결하게 보기')}</Row>
      <Row title="태그 이름" hint="끄면 태그를 아이콘으로만 보여 줍니다.">{flag('gitTagNames', '태그 이름')}</Row>
      <Row title="참조를 왼쪽에" hint="브랜치/태그 라벨을 커밋 메시지 앞에 둡니다.">{flag('gitRefsLeft', '참조를 왼쪽에')}</Row>
      <Row title="커밋 시각 표시" hint="작성 시각 대신 커밋 시각을 보여 줍니다.">{flag('gitCommitTime', '커밋 시각 표시')}</Row>
      <Row title="날짜를 짧게" hint="‘10분 전’, ‘오늘 14:20’, ‘어제 09:05’처럼 보여 줍니다. 끄면 항상 날짜와 시각을 씁니다.">{flag('gitPrettyDate', '날짜를 짧게')}</Row>
      <Row title="열" hint="커밋 메시지 열은 항상 보입니다.">
        {(['author', 'date', 'hash'] as const).map(id => <label key={id} className="check"><input type="checkbox" checked={column(id)} onChange={event => setColumn(id, event.target.checked)} /> {({ author: '작성자', date: '날짜', hash: '해시' })[id]}</label>)}</Row>
    </Group>
    <Group title="강조">
      <Row title="내 커밋" hint="작성자가 여럿일 때 내 커밋을 굵게 보여 줍니다.">{flag('gitMine', '내 커밋 강조')}</Row>
      <Row title="머지 커밋" hint="머지 커밋을 흐리게 보여 줍니다.">{flag('gitMerges', '머지 커밋 강조')}</Row>
      <Row title="현재 브랜치" hint="현재 브랜치에 들어 있는 커밋에 배경색을 줍니다.">{flag('gitCurrent', '현재 브랜치 강조')}</Row>
    </Group>
    <Group title="패널">
      <Row title="브랜치 패널">{flag('gitBranchesPane', '브랜치 패널')}</Row>
      <Row title="브랜치를 한 번 클릭하면" hint="두 번 클릭은 항상 그 브랜치로 로그를 거릅니다.">
        <Dropdown label="브랜치를 한 번 클릭하면" value={settings.gitBranchClick} options={[{ value: 'none', label: '선택만' }, { value: 'filter', label: '브랜치 필터 바꾸기' }, { value: 'navigate', label: '브랜치 헤드로 이동' }]} onChange={value => set('gitBranchClick', value as Settings['gitBranchClick'])} /></Row>
      <Row title="브랜치를 폴더로 묶기" hint="feature/… 처럼 / 앞부분이 같은 브랜치를 묶습니다.">{flag('gitBranchDirs', '브랜치를 폴더로 묶기')}</Row>
      <Row title="브랜치 패널에 태그 보기">{flag('gitBranchTags', '브랜치 패널에 태그 보기')}</Row>
      <Row title="커밋 세부 정보">{flag('gitDetails', '커밋 세부 정보')}</Row>
      <Row title="Diff 미리 보기" hint="변경된 파일을 고르면 옆에 diff를 보여 줍니다.">{flag('gitDiffPreview', 'Diff 미리 보기')}</Row>
      <Row title="변경된 파일을 폴더로 묶기">{flag('gitFilesByDir', '변경된 파일을 폴더로 묶기')}</Row>
    </Group>
    <Group title="작업">
      <Row title="업데이트 방식" hint="현재 브랜치를 업데이트할 때 원격 변경을 머지할지 리베이스할지 정합니다.">
        <Dropdown label="업데이트 방식" value={settings.gitUpdateMethod} options={[{ value: 'merge', label: '머지' }, { value: 'rebase', label: '리베이스' }]} onChange={value => set('gitUpdateMethod', value as Settings['gitUpdateMethod'])} /></Row>
      <Row title="Fetch할 때 사라진 원격 브랜치 정리 (--prune)">{flag('gitFetchPrune', 'Fetch할 때 정리')}</Row>
      <Row title="보호된 브랜치" hint="이 브랜치들에 push된 커밋은 메시지 편집, 삭제, 스쿼시, 대화형 리베이스를 막습니다. 쉼표로 구분합니다.">
        <input type="text" value={settings.gitProtected} maxLength={500} aria-label="보호된 브랜치" onChange={event => set('gitProtected', event.target.value)} /></Row>
      <Row title="즐겨찾기 브랜치" hint="브랜치 패널에서 별표로 표시하고 위쪽에 둡니다. 브랜치 메뉴에서도 바꿀 수 있습니다. 쉼표로 구분합니다.">
        <input type="text" key={settings.gitFavorites.join(',')} defaultValue={settings.gitFavorites.join(', ')} aria-label="즐겨찾기 브랜치" onBlur={event => set('gitFavorites', event.target.value.split(',').map(item => item.trim()).filter(Boolean).slice(0, 64))} /></Row>
    </Group>
  </>;
}

function SectionFrame({ label, searching, children }: { label: string; searching: boolean; children: ReactNode }) {
  if (!searching) return children;
  return <div className="setting-block"><h3 className="settings-search-title">{label}</h3>{children}</div>;
}

// Where the user dragged the settings dialog. Module state on purpose: it survives closing and reopening the dialog,
// and an app restart (a fresh page) puts it back in the centre.
let settingsOffset = { x: 0, y: 0 };
// Moves the dialog by (x, y) from its centred spot, clamped so no edge leaves the window.
function placeSettings(dialog: HTMLElement, x: number, y: number) {
  dialog.style.translate = '';
  const rect = dialog.getBoundingClientRect();
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));
  // Leave the bottom status bar clear while that section is showing it live.
  const bottom = dialog.classList.contains('bar-live') ? 36 : 0;
  // The top edge stays under the bar the window controls sit in, or the close button ends up beneath them.
  const [minY, maxY] = dialogYRange(rect.top, rect.bottom, innerHeight, windowBarHeight(), bottom);
  settingsOffset = { x: clamp(x, -rect.left, innerWidth - rect.right), y: clamp(y, minY, maxY) };
  dialog.style.translate = `${settingsOffset.x}px ${settingsOffset.y}px`;
  return settingsOffset.x !== x || settingsOffset.y !== y; // pushed against the screen edge
}
function dragSettings(event: PointerEvent<HTMLElement>) {
  if (event.button !== 0 || (event.target as Element).closest('button, input, select, textarea, a')) return;
  const handle = event.currentTarget, dialog = handle.closest('dialog')!;
  const start = { x: event.clientX - settingsOffset.x, y: event.clientY - settingsOffset.y };
  handle.setPointerCapture(event.pointerId);
  const edge = edgeHaptic();
  const move = (next: globalThis.PointerEvent) => edge(placeSettings(dialog, next.clientX - start.x, next.clientY - start.y));
  const end = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('lostpointercapture', end); };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('lostpointercapture', end);
}

const lookNames: Record<string, string> = {
  theme: '색 테마', accent: '강조 색', dim: '비활성 pane', zoom: '화면 배율', sidebar: '사이드바 접기', sidebarWidth: '사이드바 너비',
  termSize: '글꼴 크기', termFont: '글꼴', termWeight: '글꼴 굵기', termCursor: '커서 모양', termBlink: '커서 깜빡임',
  termName: '글꼴 이름', termLine: '줄 높이', termSpace: '글자 간격', termContrast: '최소 대비', termBold: '굵은 글자',
  chatSize: '채팅 글꼴', chatWidth: '대화 너비', chatComposer: '입력창 높이', chatTools: '도구 호출', chatToolMode: '도구 호출 표시', chatThink: '생각 과정', chatStream: '부드러운 스트리밍',
  diffSize: 'diff 글꼴 크기', diffFont: 'diff 글꼴', diffName: 'diff 글꼴 이름', diffWrap: '자동 줄바꿈', diffLayout: 'diff 표시', diffFold: '구간 접기', diffContext: '주변 줄', diffWidth: '패널 너비',
  usage: '사용량 색', clock12: '12시간제', clockSec: '초 표시'
};
const TOOL_PREVIEW = ['Read src/app.ts', 'Grep PORT', 'Edit src/server.ts', 'Bash npm test'];
export function LookPreview({ id, settings, previewTheme = '' }: { id: string; settings: Settings; previewTheme?: string }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if ((id !== 'clock12' && id !== 'clockSec') || !settings.clockSeconds) return;
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, [id, settings.clockSeconds]);
  if (!id || id === 'none') return <aside className="look-preview" aria-label="설정 미리보기"><p className="look-empty">미리보기가 없습니다</p></aside>;
  const sampling = id === 'theme' && previewTheme ? themeById(previewTheme) : themeById(settings.theme);
  const paint = sampling.vars;
  const accent = id === 'theme' && previewTheme ? paint['--accent'] : (settings.accentColor || paint['--accent']);
  const mono = terminalFontStack;
  const family = id.startsWith('term') ? 'term' : id.startsWith('chat') ? 'chat' : id.startsWith('diff') ? 'diff' : id;
  const shell = family === 'theme' || family === 'accent' || family === 'dim' || family === 'zoom' || family === 'sidebar' || family === 'sidebarWidth';
  const themeLabel = id === 'theme' && previewTheme ? sampling.label : '';
  return <aside className="look-preview" aria-label="설정 미리보기">
    <h4>{themeLabel || lookNames[id] || '미리보기'}</h4>
    {shell && <div className="look-zoom">
      <div className="look-app" style={{ '--l-bg': paint['--bg'], '--l-surface': paint['--surface'], '--l-line': paint['--border'], '--l-fg': paint['--fg'], '--l-muted': paint['--muted'], '--l-accent': accent, ...(id === 'zoom' ? { transform: `scale(${settings.uiZoom / 100})`, transformOrigin: 'top left' } : {}) } as CSSProperties}>
        <div className={`look-side${settings.sidebarCompact && id !== 'sidebarWidth' ? ' compact' : ''}`} style={!settings.sidebarCompact || id === 'sidebarWidth' ? { width: 22 + (settings.sidebarWidth - 160) / 8 } : undefined}>
          <i className="on" /><i /><i />
        </div>
        <div className="look-panes">
          <div className="look-pane on"><b /><b className="short" /></div>
          <div className={`look-pane${settings.dimInactivePanes ? ' dim' : ''}`}><b /><b className="short" /></div>
        </div>
      </div>
    </div>}
    {id === 'theme' && <pre className="look-theme-term" style={{ background: paint['--term-bg'], color: paint['--term-fg'], borderColor: paint['--border'] }}>
      <span style={{ color: paint['--term-green'] }}>$</span> claude{'\n'}
      <span style={{ color: paint['--term-blue'] }}>ready</span>
      <span style={{ color: paint['--faint'] }}>, </span>
      <span style={{ color: paint['--term-yellow'] }}>waiting</span>
    </pre>}
    {family === 'term' && <pre className="look-term" style={{ fontFamily: mono(settings.terminalFont), fontSize: settings.terminalFontSize, fontWeight: settings.terminalFontWeight, lineHeight: settings.lineHeight, letterSpacing: settings.letterSpacing }}>
      <span className="dim">~/my-app $ </span>claude{'\n'}
      <span className={settings.boldBright ? 'bright' : ''} style={{ fontWeight: 700 }}>Claude</span> 포트를 환경 변수로 바꿉니다.{'\n'}
      <span style={{ color: settings.minimumContrast > 1 ? 'var(--fg)' : 'var(--faint)' }}>주석, 낮은 대비</span>
      <span className={`look-caret ${settings.cursorStyle}${settings.cursorBlink ? ' blink' : ''}`} />
    </pre>}
    {family === 'chat' && <div className="look-chat" style={{ fontSize: settings.chatFontSize, width: ({ narrow: '78%', default: '88%', wide: '96%', full: '100%' } as const)[settings.chatWidth] }}>
      {settings.chatThinkingOpen !== 'never' && <p className="look-think">{settings.chatThinkingOpen === 'live' ? '생각 중…' : '포트를 상수에서 찾았습니다.'}</p>}
      <p className={settings.chatSmoothStream ? 'look-stream' : ''}>알겠어, 환경 변수로 바꿀게.</p>
      {id === 'chatToolMode' && <div className="look-tools">{settings.chatToolDisplay === 'summary'
        ? <div className="look-bundle"><div className="look-bundle-head"><i />도구 4개, 실행 중</div><div className="look-bundle-rows">{TOOL_PREVIEW.map(row => <div key={row}>{row}</div>)}</div></div>
        : TOOL_PREVIEW.map(row => <div key={row} className="look-tool">{row}</div>)}</div>}
      <div className={`look-tool${settings.chatToolsOpen ? ' open' : ''}`}><b>Edit</b> src/server.ts{settings.chatToolsOpen && <small>PORT = process.env.PORT</small>}</div>
      <div className="look-compose" style={{ maxHeight: Math.round(settings.chatComposerMax / 4) }}>긴 글을 쓰면 이 높이에서 멈춥니다.</div>
    </div>}
    {family === 'diff' && <div className={`look-diff${settings.diffLayout === 'inline' ? '' : ' split'}${settings.wordWrap ? ' wrap' : ''}`} style={{ fontFamily: mono(settings.diffFont || settings.terminalFont), fontSize: settings.fontSize }}>
      {settings.diffLayout !== 'inline' && <div><div> const port = 3000;</div><div className="add"> const port = env.PORT;</div></div>}
      {settings.diffLayout === 'inline'
        ? <div><div className="del">- const port = 3000;</div><div className="add">+ const port = env.PORT;</div></div>
        : <div><div className="del"> const port = 3000;</div><div className="add"> const port = env.PORT;</div></div>}
      {settings.diffFoldUnchanged && <div className="fold">⋯ 바뀌지 않은 {settings.diffContextLines}줄 주변만</div>}
      {id === 'diffWidth' && <i style={{ width: `${Math.round((settings.reviewWidth - 320) / 1280 * 100)}%` }} />}
    </div>}
    {id === 'usage' && <p className="look-usage" data-usage-style={settings.usageStyle}>{[10, 45, 70, 90].map(value => <span key={value} className={`usage-window${settings.usageColors ? ' graded' : ''}`} style={settings.usageColors ? { '--usage-hue': usageHue(value) } as CSSProperties : undefined}>{value}%</span>)}</p>}
    {id === 'clock12' || id === 'clockSec' ? <p className="look-clock">{now.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: settings.clockSeconds ? '2-digit' : undefined, hour12: settings.clock12h })}</p> : null}
  </aside>;
}

export function ThemePicker({ value, onChange }: { value: ThemeId; onChange(id: ThemeId): void }) {
  const look = useContext(lookHover);
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=radio]')];
    const current = buttons.findIndex(button => button === document.activeElement);
    if (current < 0) return;
    event.preventDefault();
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : current + (event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1);
    if (index < 0 || index >= buttons.length) return;
    onChange(buttons[index].dataset.theme as ThemeId);
    buttons[index].focus();
  };
  return <div className="theme-list" role="radiogroup" aria-label="색 테마" onKeyDown={move}>
    {([['다크', 'dark'], ['라이트', 'light']] as const).map(([label, scheme]) => <div key={scheme} className="theme-list-group">
      <p className="theme-list-label">{label}</p>
      <div className="theme-list-names">
        {APP_THEMES.filter(theme => theme.scheme === scheme).map(theme => {
          const on = theme.id === value;
          return <button type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} data-theme={theme.id} key={theme.id} className={on ? 'on' : ''}
            onClick={() => onChange(theme.id)} onMouseEnter={() => look.set('theme', theme.id)} onFocus={() => look.set('theme', theme.id)}>
            <span className="theme-list-name"><i style={{ background: theme.vars['--accent'] }} />{theme.label}</span>{on && <Icon name="check" size={12} />}
          </button>;
        })}
      </div>
    </div>)}
  </div>;
}

const mobileCategories: { label: string; sections: Section[] }[] = [
  { label: '환경', sections: ['appearance', 'terminal', 'status'] },
  { label: '작업 도구', sections: ['ai', 'chat', 'orchestration', 'scheduler', 'git', 'wakatime', 'keys', 'plugins'] },
  { label: '지원', sections: ['feedback', 'about'] }
];

function SettingsCategory({ icon, label, detail, onClick, children }: { icon: IconName; label: string; detail?: string; onClick(event: MouseEvent<HTMLButtonElement>): void; children?: ReactNode }) {
  return <button type="button" className="settings-category" onClick={onClick}>
    <Icon name={icon} size={19} /><span>{label}{detail && <small>{detail}</small>}</span>{children}<Icon name="chevronRight" size={17} />
  </button>;
}

export function SettingsModal({ settings, onChange, onClose, initialSection, initialAiTab = 'common' }: { settings: Settings; onChange(settings: Settings): void; onClose(): void; initialSection?: Section; initialAiTab?: AiTab }) {
  const [section, setSection] = useState<Section | undefined>(initialSection), [aiTab, setAiTab] = useState<AiTab>(initialAiTab), [statusTab, setStatusTab] = useState<'bar' | 'chat'>('bar'), [query, setQuery] = useState(''), [finding, setFinding] = useState(false), [look, setLook] = useState(''), [lookTheme, setLookTheme] = useState('');
  const pluginUpdates = usePluginUpdateCount();
  const phone = remoteClient === 'phone', mobile = useMobile(), narrow = phone || mobile;
  const [scope, setScope] = useState<'pc' | 'device'>('pc'), device = phone && scope === 'device';
  const [deviceDetail, setDeviceDetail] = useState(false);
  const searching = !device && query.trim() !== '';
  // V1 is on, or this window may use V2: one of the two is always there on the PC itself (desk/Versions.tsx).
  const orchOn = useOrchOn() || deskHere, orchSettings = orchSettingsHere || deskHere;
  const listed = visibleSections(phone, isRemote, orchSettings, orchOn);
  const selected = listed.find(item => item.id === section) ?? (narrow ? undefined : listed[0]);
  const home = narrow && (device ? !deviceDetail : !selected);
  const shown = (id: Section) => !device && (!phone || !PHONE_HIDDEN.includes(id)) && (!isRemote || orchSettings || !REMOTE_HIDDEN.includes(id)) && (orchOn || id !== 'orchestration') && (searching || selected?.id === id);
  const missing = useMissingAgents(true), accountsHere = !isRemote || saveSettingsHere;
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => onChange({ ...settings, [key]: value });
  const number = (key: 'fontSize' | 'terminalFontSize' | 'scrollback' | 'sidebarWidth' | 'diffRefresh' | 'lineHeight' | 'cacheWarn' | 'cacheSendWarnMinutes' | 'usageRefresh' | 'letterSpacing' | 'scrollSensitivity' | 'minimumContrast' | 'diffContextLines' | 'systemRefresh' | 'reviewWidth' | 'chatFontSize' | 'chatComposerMax' | 'uiZoom' | 'diffComputeMs' | 'schedKeepRuns' | 'schedKeepOutputKB' | 'chatConcurrency', min: number, max: number, step = 1) =>
    <input type="number" min={min} max={max} step={step} value={settings[key]} onChange={event => { const value = Number(event.target.value); if (Number.isFinite(value) && value >= min && value <= max && (step < 1 || Number.isInteger(value))) set(key, value as never); }} />;
  const swipeOpen = useSwipeOpenChoice();
  const toggle = (key: 'dimInactivePanes' | 'cursorBlink' | 'copyOnSelect' | 'notifyDone' | 'notifyApproval' | 'notifySound' | 'notifyLooking' | 'cacheTimer' | 'cacheColdWarn' | 'cacheSendWarn' | 'tips' | 'followUpQueue' | 'interactiveUi' | 'worktreeGuide' | 'artifactAlways' | 'claudeSyncedPlugins' | 'usageColors' | 'claudeSession' | 'claudeSimpleModes' | 'codexSimpleModes' | 'rightClickPaste' | 'optionAsMeta' | 'confirmClose' | 'boldBright' | 'terminalGpu' | 'diffIgnoreWhitespace' | 'diffFoldUnchanged' | 'clock12h' | 'clockSeconds' | 'chatToolsOpen' | 'chatAutoScroll' | 'chatSmoothStream' | 'sidebarCompact' | 'animateInBackground' | 'confirmCloseChat' | 'confirmCloseProject' | 'treeGitColors' | 'feedbackAgentTool' | 'feedbackAiContext' | 'chatDarker' | 'promptSuggestions' | 'limitResume' | 'keepAwake') =>
    <input type="checkbox" role="switch" checked={settings[key]} onChange={event => set(key, event.target.checked as never)} />;
  // Switch on = the agent is not in the list (shown / alerting).
  const inList = (key: 'agentsOff' | 'agentsMuted', agent: string, label: string) =>
    <input type="checkbox" role="switch" aria-label={label} checked={!settings[key].includes(agent)} onChange={event => set(key, event.target.checked ? settings[key].filter(item => item !== agent) : [...settings[key], agent])} />;
  const statusSwitch = (id: string, label: string) =>
    <input type="checkbox" role="switch" aria-label={label} checked={settings.statusItems.includes(id)} onChange={event => set('statusItems', event.target.checked ? [...settings.statusItems.filter(item => item !== id), id] : settings.statusItems.filter(item => item !== id))} />;
  const installedFonts = useMemo(() => installedTerminalFonts(), []);
  const terminalFontOptions = useMemo(() => monoFontDropdownOptions(settings.terminalFont, installedFonts, '시스템 기본'), [installedFonts, settings.terminalFont]);
  const diffFontOptions = useMemo(() => monoFontDropdownOptions(settings.diffFont, installedFonts, '터미널과 같음'), [installedFonts, settings.diffFont]);
  const argsRow = (agent: 'claude' | 'codex' | 'grok', key: 'claudeArgs' | 'codexArgs' | 'grokArgs', example: string) =>
    <Row title={`${agentNames[agent]} 추가 실행 인자`} hint={`실행 명령 뒤에 붙는 인자입니다. 예: ${example}, 새로 열거나 복원하는 터미널부터 적용됩니다.`}>
      <input type="text" value={settings[key]} maxLength={512} placeholder={example} aria-label={`${agentNames[agent]} 추가 실행 인자`}
        onChange={event => set(key, event.target.value.replace(/[\x00-\x1f\x7f]/g, ''))} /></Row>;
  const soundPicker = (title: string, hint: string, key: 'soundDone' | 'soundAttention') =>
    <Row title={title} hint={hint}><Dropdown label={title} value={settings[key]} options={soundIds.map(id => ({ value: id, label: sounds[id].label }))} onChange={value => { set(key, value); playSound(value, settings.soundVolume); }} />
      <IconButton icon="bell" label={`${title} 미리 듣기`} onClick={() => playSound(settings[key], settings.soundVolume)} /></Row>;
  // A section named in a note ("외관에서 바꿉니다") is a link to it, so the user does not go looking for it.
  const goTo = (to: Section, label: string, tab?: AiTab) =>
    <button type="button" className="setting-link" onClick={() => { setQuery(''); if (tab) setAiTab(tab); setSection(to); }}>{label}</button>;
  const root = useRef<HTMLDivElement>(null), body = useRef<HTMLDivElement>(null);
  const backButton = useRef<HTMLButtonElement>(null), categoryButton = useRef<HTMLButtonElement | null>(null);
  const homeScroll = useRef(0);
  const searchOpen = finding || searching;
  const onBack = () => {
    if (searchOpen) { setQuery(''); setFinding(false); }
    else if (deviceDetail) setDeviceDetail(false);
    else setSection(undefined);
  };
  useEffect(() => {
    if (!narrow) {
      root.current?.querySelector<HTMLElement>('.settings-nav button[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (body.current) body.current.scrollTop = home && !searchOpen ? homeScroll.current : 0;
    if (!searchOpen) {
      if (home && categoryButton.current?.isConnected) categoryButton.current.focus({ preventScroll: true });
      else if (!home) backButton.current?.focus({ preventScroll: true });
    }
  }, [narrow, home, selected, deviceDetail, searchOpen]);
  const appearance = shown('appearance') && !searching;
  const barLive = !narrow && shown('status') && !searching && statusTab === 'bar';
  const lookApi = useMemo(() => ({ id: look, set: (id: string, theme = '') => { setLook(id); setLookTheme(theme); } }), [look]);
  useEffect(() => {
    // Reapply the last spot, and keep it inside the window when the window shrinks or the status-bar section changes the height.
    const dialog = root.current!.closest('dialog')!;
    if (narrow) { dialog.style.translate = ''; return; }
    const fit = () => placeSettings(dialog, settingsOffset.x, settingsOffset.y);
    fit();
    const done = (event: TransitionEvent) => { if (event.target === dialog && event.propertyName === 'height') fit(); };
    dialog.addEventListener('transitionend', done);
    addEventListener('resize', fit);
    return () => { dialog.removeEventListener('transitionend', done); removeEventListener('resize', fit); };
  }, [barLive, narrow]);
  const shared = useAgentSettings();
  const sharedSwitch = (label: string, on: boolean, key: 'connectors' | 'idleCompact') =>
    <input type="checkbox" role="switch" aria-label={label} checked={on} onChange={event => shared.set('claude', { [key]: event.target.checked })} />;
  const agentBody = (tab: 'claude' | 'codex' | 'grok') => <>
    {tab !== 'grok' && <AgentDefaults agent={tab} settings={shared} />}
    <h4 className="setting-group">실행</h4>
    <Row title="런처에 표시" hint="새 탭 메뉴, 새 pane, 명령 팔레트에 표시합니다. 끄면 목록에서만 숨깁니다.">{inList('agentsOff', tab, `${agentNames[tab]} 표시`)}</Row>
    {tab === 'claude' && argsRow('claude', 'claudeArgs', '--verbose')}
    {tab === 'codex' && argsRow('codex', 'codexArgs', '--search')}
    {tab === 'grok' && argsRow('grok', 'grokArgs', '--model grok-4.7')}
    {(tab === 'claude' || tab === 'codex') && !device && <Row title="CLI 버전" hint="새 버전이 나오면 설정 버튼에 점이 찍힙니다. 이미 열린 채팅과 터미널은 시작할 때의 버전을 그대로 씁니다."><CliUpdateRow agent={tab} /></Row>}
    {tab === 'grok' ? <p className="setting-note">Grok Build는 터미널에서 grok login으로 한 번 로그인하면 채팅과 터미널이 같은 계정을 씁니다.</p> : <><ChatAuthSettings agent={tab} />
      {accountsHere && <p className="setting-note">돌려쓰기와 역할은 {goTo('ai', '여러 계정', 'accounts')}에서 Claude와 Codex 계정을 함께 정합니다.</p>}</>}
    {(tab === 'claude' || tab === 'codex') && <>
      <h4 className="setting-group">권한 모드</h4>
      <Row title="모드 간소화" hint="입력창의 권한 모드 목록에 자동, 계획, Bypass만 남깁니다. 끄면 기본과 편집 허용을 포함해 모든 모드를 표시합니다. 지금 쓰는 모드는 그 채팅에서 계속 보입니다.">{toggle(tab === 'claude' ? 'claudeSimpleModes' : 'codexSimpleModes')}</Row>
    </>}
    <h4 className="setting-group">알림</h4>
    <Row title="이 에이전트의 알림" hint="끄면 이 에이전트의 알림과 소리를 모두 끕니다. 알림 종류와 소리는 ‘공용’에서 정합니다.">{inList('agentsMuted', tab, `${agentNames[tab]} 알림`)}</Row>
    {tab !== 'codex' && <>
      <h4 className="setting-group">신뢰한 MCP</h4>
      <McpTrustList provider={tab} settings={settings} onChange={onChange} shared={shared} />
    </>}
    {tab !== 'grok' && <>
      <h4 className="setting-group">사용량 (상태바)</h4>
      {tab === 'claude' && <>
        <Row title="사용량 표시" hint="5시간/주간 한도 사용률. Claude Code 로그인 정보로 조회합니다.">{statusSwitch('claudeusage', 'Claude Code 사용량 표시')}</Row>
        <Row title="Claude 5시간 한도 표시" hint="5시간 한도가 없는 플랜(Ultra 등)이면 끄세요. 이 설정을 끄면 사용량 상세에서도 5시간 한도가 숨겨집니다.">{toggle('claudeSession')}</Row>
      </>}
      {tab === 'codex' && <Row title="사용량 표시" hint="Codex ChatGPT 로그인 또는 최근 세션 기록으로 조회합니다.">{statusSwitch('codexusage', 'Codex 사용량 표시')}</Row>}
      <UsageMeters provider={tab} settings={settings} onChange={onChange} />
      <p className="setting-note">색과 모양은 {goTo('appearance', '외관')}에서, 갱신 주기는 {goTo('ai', '공용', 'common')}에서 정합니다.</p>
    </>}
    {tab === 'grok' && <>
      <h4 className="setting-group">사용량 (상태바)</h4>
      <Row title="사용량 표시" hint="플랜의 기간별 한도 사용률을 표시합니다. 터미널에서 grok login을 해 두면 조회됩니다.">{statusSwitch('grokusage', 'Grok Build 사용량 표시')}</Row>
      <UsageMeters provider={tab} settings={settings} onChange={onChange} />
      <p className="setting-note">색과 모양은 {goTo('appearance', '외관')}에서, 갱신 주기는 {goTo('ai', '공용', 'common')}에서 정합니다.</p>
    </>}
    {tab === 'claude' && <>
      <h4 className="setting-group">프롬프트 캐시/입력</h4>
      <Row title="프롬프트 캐시 타이머" hint="터미널/채팅 헤더에 캐시가 식기까지 남은 시간을 표시합니다. 사이드바에는 곧 식을 때와 식은 뒤에만 시간을 표시하고, 평소에는 불꽃 아이콘만 둡니다.">{toggle('cacheTimer')}</Row>
      {settings.cacheTimer && <Row title="식기 전 경고 시점" hint="남은 시간이 이 비율 이하이면 노란색(곧 식음)으로 바뀝니다. (5–50%)">{number('cacheWarn', 5, 50)}</Row>}
      <Row title="캐시가 식은 뒤 전송 경고" hint="캐시가 이미 식은 채로 메시지를 보내려 하면 먼저 확인합니다. 대화 전체가 캐시 없이 다시 처리됩니다. 후속 대기열의 자동 전송에도 적용됩니다.">{toggle('cacheColdWarn')}</Row>
      <Row title="곧 식을 때도 경고" hint="캐시가 식기 직전에 보내려 할 때도 확인합니다. 자주 뜰 수 있어 기본은 꺼짐입니다.">{toggle('cacheSendWarn')}</Row>
      {settings.cacheSendWarn && <Row title="경고 기준 남은 시간(분)" hint="1시간 캐시의 남은 시간이 이 값 이하이면 경고합니다. 5분 캐시는 식은 뒤에만 경고합니다. (1–60분)">{number('cacheSendWarnMinutes', 1, 60)}</Row>}
      {shared.values && <Row title="캐시 만료 전 자동 Compact" hint="1시간 캐시의 채팅이 쉬는 동안 캐시가 식기 직전에 /compact를 한 번 실행해, 돌아왔을 때 요약만 새로 기록되게 합니다. 요약은 세부 내용을 잃고, 돌아오지 않아도 사용량을 씁니다. 5분 캐시는 제외, 오케스트레이터 채팅은 이 설정과 상관없이 항상 켜집니다. 채팅마다 /idlecompact로 바꿀 수 있습니다. 터미널에서는 Claude Code가 직접 합니다.">{sharedSwitch('캐시 만료 전 자동 Compact', shared.values.claude.idleCompact !== false, 'idleCompact')}</Row>}
      {shared.values && shared.values.claude.idleCompact !== false && <Row title="자동 Compact 기준(k 토큰)" hint="컨텍스트가 이 크기 이상일 때만 합니다. 기본 110k, 최소 100k. 값을 바꾸면 터미널의 Claude Code에도 적용되고, 바꾸기 전에는 터미널만 Claude Code의 기본값(200k)을 따릅니다. (100–1000)"><input type="number" min={100} max={1000} aria-label="자동 Compact 기준" key={shared.values.claude.idleCompactMinK} defaultValue={shared.values.claude.idleCompactMinK} onBlur={event => { const value = Number(event.target.value); if (Number.isInteger(value) && value >= 100 && value <= 1000) { if (value !== shared.values!.claude.idleCompactMinK) shared.set('claude', { idleCompactMinK: value }); } else event.target.value = String(shared.values!.claude.idleCompactMinK); }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} /></Row>}
      {!isRemote && <Row title="팁 표시" hint="기능과 단축키를 소개하는 팁을 한 번씩 표시합니다.">{toggle('tips')}</Row>}
      <Row title="Follow-up 대기열 (Tab)" hint="Claude가 작업 중일 때 입력창에서 Tab을 누르면 메시지를 대기열에 넣고 작업이 끝나면 보냅니다. 끄면 Tab은 항상 Claude Code로 전달됩니다.">{toggle('followUpQueue')}</Row>
      <Row title="인터랙티브 UI" hint="계산기, 폼, 미리보기처럼 UI가 더 나은 답변을 채팅 안에서 직접 조작할 수 있게 보여 줍니다. 격리된 샌드박스에서 실행되며, 끄면 코드 블록으로 표시됩니다. 새 채팅부터 적용됩니다.">{toggle('interactiveUi')}</Row>
      <Row title="worktree 자동 이동 안내" hint="켜면 새 채팅의 AI 에이전트가 같은 저장소에서 다른 채팅이 일하거나 작업이 길 때 스스로 git worktree로 옮겨 작업합니다. 끄면 시작한 폴더에서 그대로 작업합니다. 새 채팅부터 적용됩니다.">{toggle('worktreeGuide')}</Row>
      <Row title="Artifact 항상 켜기" hint="기본은 메시지에 ‘artifact’, ‘아티팩트’가 들어갈 때만 그 채팅에서 Artifact 도구를 켭니다. 이 옵션을 켜면 모든 채팅이 처음부터 켜지지만 요청마다 컨텍스트가 약 1.3만 토큰 늘어납니다.">{toggle('artifactAlways')}</Row>
      {shared.values && <Row title="claude.ai 커넥터" hint="claude.ai 계정에 연결한 서비스(Figma, Google 문서 등)를 채팅과 터미널의 Claude Code에서 쓸 수 있게 합니다. 끄면 시작이 빨라지고 컨텍스트가 줄어들지만 그 서비스는 쓸 수 없습니다. 열려 있는 채팅은 다시 시작될 때 적용됩니다.">{sharedSwitch('claude.ai 커넥터', shared.values.claude.connectors, 'connectors')}</Row>}
      {(!isRemote || saveSettingsHere) && <Row title="계정 동기 플러그인·스킬" hint="claude.ai 계정에 설치돼 따라오는 플러그인(engineering·design·data 등)과 스킬(docs·pdf 등)을 Claude 채팅에서 쓸 수 있게 합니다. 끄면 그 플러그인이 달고 오는 서비스 연결(Slack·Figma 등)까지 빠져 컨텍스트가 줄어듭니다. claude.ai 커넥터와는 별개이고, 계정에서 지우려면 claude.ai의 플러그인·스킬 화면에서 끄세요. 열려 있는 채팅은 다시 시작될 때 적용됩니다.">{toggle('claudeSyncedPlugins')}</Row>}
    </>}
  </>;
  const searchInput = <input type="search" className="settings-search" autoFocus placeholder="설정 검색" aria-label="설정 검색" value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => {
    if (event.key !== 'Escape') return;
    event.preventDefault(); event.stopPropagation();
    if (query) setQuery(''); else setFinding(false);
  }} />;
  const updateDot = <i className="plugin-new-dot nav-dot" role="img" aria-label={`플러그인 업데이트 ${pluginUpdates}개`} />;
  const swipeSetting = <Row title="밀어서 사이드바 열기" hint="작업 화면을 오른쪽으로 밀면 프로젝트 사이드바가 열립니다. 가로 스크롤, 터미널, 편집기, 입력창에서는 원래 동작을 합니다."><input type="checkbox" role="switch" aria-label="밀어서 사이드바 열기" checked={swipeOpen} onChange={event => setSwipeOpenChoice(event.target.checked)} /></Row>;
  const openAppSettings = openDeviceSettings ?? closeRemote;
  const openCategory = (next: Section | 'remote', button: HTMLButtonElement) => {
    homeScroll.current = body.current?.scrollTop ?? 0;
    categoryButton.current = button;
    if (next === 'remote') setDeviceDetail(true);
    else setSection(next);
  };
  return <Modal className={`settings-modal${narrow ? ' settings-mobile' : ''}${barLive ? ' bar-live' : ''}`} labelledBy="settings-title" region="설정" animateExit={!narrow} onClose={narrow && (!home || searchOpen) ? onBack : onClose}>
    <settingsQuery.Provider value={query}>
    <lookHover.Provider value={lookApi}>
    <div className={`settings${searching ? ' settings-searching' : ''}`} ref={root}>
      {!narrow && <nav className="settings-nav" aria-label="설정 분류">
        <h2 id="settings-title" className="settings-drag" onPointerDown={dragSettings}>설정</h2>
        {listed.map(item => <button key={item.id} aria-pressed={!searching && selected?.id === item.id} onClick={() => { setQuery(''); setSection(item.id); }}><Icon name={item.icon} />{item.label}{item.id === 'plugins' && pluginUpdates > 0 && updateDot}</button>)}
      </nav>}
      <div className="settings-main">
      {narrow ? <header className="settings-mobile-header">
        {(searchOpen || !home) && <button ref={backButton} type="button" className="icon-btn" aria-label={searchOpen ? '검색 닫기' : '설정 목록으로'} onClick={onBack}><Icon name="arrowLeft" /></button>}
        <h2 id="settings-title" hidden={searchOpen}>{searchOpen ? '설정 검색' : home ? '설정' : device ? '원격 연결' : selected?.label}</h2>
        {searchOpen ? searchInput : !device && <IconButton icon="search" label="설정 검색" tip="none" onClick={() => { if (home) homeScroll.current = body.current?.scrollTop ?? 0; setFinding(true); }} />}
        <IconButton icon="x" label="설정 닫기" onClick={onClose} />
      </header> : <header className="settings-drag" onPointerDown={dragSettings}>
        <h3>{searching ? '검색' : selected?.label}</h3>
        <IconButton icon="search" label={finding ? '검색 닫기' : '설정 검색'} onClick={() => { setQuery(''); setFinding(!finding); }} />
        {searchOpen && <div className="settings-searchbar">{searchInput}</div>}
        <IconButton icon="x" label="설정 닫기" onClick={onClose} />
      </header>}
      <div className="settings-content">
      <div className="settings-body" ref={body}>
        {narrow && <div className="settings-mobile-home" hidden={!home || searchOpen}>
          {phone && <div className="settings-scope" role="group" aria-label="설정 대상">
            <button type="button" aria-pressed={!device} onClick={() => setScope('pc')}>연결한 PC</button>
            <button type="button" aria-pressed={device} onClick={() => setScope('device')}>이 기기</button>
          </div>}
          {device ? <nav className="settings-category-list" aria-label="이 기기 설정">
            {openAppSettings && <SettingsCategory icon="settings" label="ADE 앱 설정" detail={openDeviceSettings ? '화면, 제스처, 알림, 계정' : 'PC 목록으로 돌아가 앱 설정 열기'} onClick={openAppSettings} />}
            <SettingsCategory icon="wifi" label="원격 연결" detail="데이터 절약, 사이드바 제스처" onClick={event => openCategory('remote', event.currentTarget)} />
          </nav> : <nav aria-label="설정 분류">
            {mobileCategories.map(group => {
              const items = group.sections.flatMap(id => listed.filter(item => item.id === id));
              return items.length > 0 && <section key={group.label} className="settings-category-group">
                <h3>{group.label}</h3>
                <div className="settings-category-list">
                  {items.map(item => <SettingsCategory key={item.id} icon={item.icon} label={item.label} onClick={event => openCategory(item.id, event.currentTarget)}>
                    {item.id === 'plugins' && pluginUpdates > 0 && updateDot}
                  </SettingsCategory>)}
                </div>
              </section>;
            })}
            {phone && <p className="setting-note">{saveSettingsHere ? '여기서 바꾼 설정은 이 PC에도 저장되어 PC 창과 다른 원격 화면에 함께 적용됩니다. 화면 배율과 배치처럼 이 기기만의 설정, 보안·계정 설정은 제외입니다.' : '여기서 바꾼 설정은 현재 원격 화면에만 적용됩니다.'}</p>}
          </nav>}
        </div>}
        {device && deviceDetail && <Group>
          {can('session/lazy') && <Row title="데이터 절약" hint="보고 있는 화면만 받습니다. 도구 내용과 지난 대화는 열거나 스크롤할 때 받습니다. 바꾸면 화면을 다시 불러옵니다.">
            <input type="checkbox" role="switch" aria-label="데이터 절약" checked={dataSaverChoice()} onChange={event => setDataSaver(event.target.checked)} /></Row>}
          {swipeSetting}
        </Group>}
        {searching && <p className="search-empty">일치하는 설정이 없습니다.</p>}
        {shown('appearance') && <SectionFrame label="외관" searching={searching}>
          <Group title="전체">
            <Row title="색 테마" hint={`화면, 터미널, diff에 함께 적용됩니다. ${narrow ? '' : '이름에 올리면 오른쪽 미리보기가 그 테마로 바뀝니다. '}기본 다크가 아닌 다크 테마는 Chat 화면만 더 어둡게 할 수 있습니다.`} preview="theme">
              <ThemePicker value={settings.theme} onChange={value => set('theme', value)} />
              {narrow && appearance && <details className="settings-inline-preview">
                <summary>테마 미리 보기</summary>
                <LookPreview id="theme" settings={settings} />
              </details>}
              {themeById(settings.theme).scheme === 'dark' && settings.theme !== 'dark' && <label className="theme-chat-dark">
                <span>Chat 화면만 더 어둡게<small>말풍선, 코드, 입력창, 카드의 밝은 면을 기본 다크만큼 낮춥니다. 다른 화면은 그대로입니다.</small></span>
                {toggle('chatDarker')}
              </label>}
            </Row>
            <Row title="강조 색" hint="버튼, 선택, 포커스 표시에 쓰는 색입니다. 기본은 테마 색을 씁니다." preview="accent">
              <span className="accent-choices" role="radiogroup" aria-label="강조 색">
                <button type="button" role="radio" aria-checked={settings.accentColor === ''} aria-label="기본" title="기본" style={{ '--swatch': themeById(settings.theme).vars['--accent'] } as CSSProperties} onClick={() => set('accentColor', '')} />
                {accentChoices.map(([color, label]) => <button type="button" role="radio" key={color} aria-checked={settings.accentColor.toLowerCase() === color} aria-label={label} title={label} style={{ '--swatch': color } as CSSProperties} onClick={() => set('accentColor', color)} />)}
              </span>
              <input type="color" value={settings.accentColor || themeById(settings.theme).vars['--accent']} aria-label="강조 색 직접 고르기" onChange={event => set('accentColor', event.target.value)} />
            </Row>
            {!phone && <Row title="비활성 pane 흐리게" hint="포커스가 없는 터미널, 채팅, 편집기를 흐리게 표시합니다." preview="dim">{toggle('dimInactivePanes')}</Row>}
            {typeof desktop()?.setZoom === 'function' && <Row title="화면 배율" hint="앱 전체 크기를 바꿉니다. (80–150%) 터미널 글꼴 크기는 아래 터미널에서 정합니다." preview="zoom">{number('uiZoom', 80, 150, 5)}</Row>}
            {hapticSupported() && <Row title="햅틱 피드백" hint="크기 조절이 한계에 닿을 때, 끌어서 옮긴 항목의 놓일 자리가 바뀌거나 놓일 때, 복사할 때 트랙패드가 가볍게 반응합니다. 손가락이 트랙패드에 닿아 있을 때만 느껴집니다."><input type="checkbox" role="switch" aria-label="햅틱 피드백" checked={settings.hapticFeedback} onChange={event => set('hapticFeedback', event.target.checked)} /></Row>}
            {!phone && <Row title="사이드바 접기" hint="프로젝트 사이드바를 아이콘만 보이는 좁은 막대로 줄입니다. 단축키로도 바꿀 수 있습니다." preview="sidebar">{toggle('sidebarCompact')}</Row>}
            {!phone && <Row title="백그라운드에서도 애니메이션 유지" hint="끄면 창이 포커스를 잃었을 때 반복 애니메이션(로딩 표시 등)을 멈춰 CPU/GPU 사용을 줄입니다. 켜면 다른 앱을 보는 동안에도 계속 움직입니다.">{toggle('animateInBackground')}</Row>}
            {!phone && <Advanced>
              <Row title="프로젝트 사이드바 너비" hint="사이드바 경계를 끌어서도 바꿀 수 있습니다. (160–480px)" preview="sidebarWidth">{number('sidebarWidth', 160, 480)}</Row>
            </Advanced>}
          </Group>
          {mobile && !phone && <Group title="모바일">{swipeSetting}</Group>}
          {!phone && <Group title="터미널">
            <Row title="글꼴 크기" preview="termSize">{number('terminalFontSize', 8, 40)}</Row>
            <Row title="글꼴" hint="이 컴퓨터에 설치된 글꼴만 목록에 나옵니다." preview="termFont">
              <Dropdown label="터미널 글꼴" value={settings.terminalFont} options={terminalFontOptions} onChange={value => set('terminalFont', value)} /></Row>
            <Row title="글꼴 굵기" preview="termWeight"><Dropdown label="글꼴 굵기" value={String(settings.terminalFontWeight)} options={[{ value: '300', label: '얇게' }, { value: '400', label: '보통' }, { value: '500', label: '중간' }, { value: '600', label: '굵게' }]} onChange={value => set('terminalFontWeight', Number(value))} /></Row>
            <Row title="커서 모양" preview="termCursor"><Dropdown label="커서 모양" value={settings.cursorStyle} options={[{ value: 'bar', label: '막대' }, { value: 'block', label: '블록' }, { value: 'underline', label: '밑줄' }]} onChange={value => set('cursorStyle', value as Settings['cursorStyle'])} /></Row>
            <Row title="커서 깜빡임" preview="termBlink">{toggle('cursorBlink')}</Row>
            <Advanced>
              <Row title="글꼴 이름 직접 입력" hint="목록에 없는 글꼴 이름을 입력할 때 씁니다." preview="termName">
                <input type="text" value={settings.terminalFont} maxLength={200} placeholder="JetBrains Mono" aria-label="터미널 글꼴 직접 입력" onChange={event => set('terminalFont', event.target.value)} /></Row>
              <Row title="줄 높이" preview="termLine">{number('lineHeight', 1, 2, 0.05)}</Row>
              <Row title="글자 간격" hint="글자 사이 간격입니다. 픽셀 단위 (0–5)" preview="termSpace">{number('letterSpacing', 0, 5)}</Row>
              <Row title="최소 대비" hint="글자와 배경의 대비가 이 값보다 낮으면 글자색을 보정합니다. 1이면 끕니다. (1–21)" preview="termContrast">{number('minimumContrast', 1, 21, 0.5)}</Row>
              <Row title="굵은 글자를 밝은 색으로" hint="굵은 글자에 밝은 색 팔레트를 씁니다." preview="termBold">{toggle('boldBright')}</Row>
              <Row title="GPU 렌더링 (WebGL)" hint="끄면 DOM 렌더러를 씁니다. 글자가 깨지거나 GPU 문제가 있을 때만 끄세요." preview={false}>{toggle('terminalGpu')}</Row>
            </Advanced>
          </Group>}
          <Group title="채팅">
            <Row title="글꼴 크기" hint="대화 본문 크기입니다. (11–20px)" preview="chatSize">{number('chatFontSize', 11, 20)}</Row>
            {!phone && <Row title="대화 너비" hint="대화와 입력창의 최대 너비입니다." preview="chatWidth">
              <Dropdown label="대화 너비" value={settings.chatWidth} options={[{ value: 'narrow', label: '좁게' }, { value: 'default', label: '기본' }, { value: 'wide', label: '넓게' }, { value: 'full', label: '가득' }]} onChange={value => set('chatWidth', value as Settings['chatWidth'])} /></Row>}
            <Row title="파일 칩 표시" hint="답변에 나온 파일을 프로젝트 상대 경로 또는 파일 이름으로 표시합니다. 칩에 마우스를 올리면 전체 경로를 볼 수 있습니다." preview={false}>
              <Dropdown label="파일 칩 표시" value={settings.chatFileChipLabel} options={[{ value: 'path', label: '상대 경로' }, { value: 'name', label: '파일 이름만' }]} onChange={value => set('chatFileChipLabel', value as Settings['chatFileChipLabel'])} /></Row>
            <Row title="생각 과정 표시" hint="‘응답 중에만’은 생각이 스트리밍되는 동안만 펼치고 끝나면 접습니다." preview="chatThink">
              <Dropdown label="생각 과정 표시" value={settings.chatThinkingOpen} options={[{ value: 'live', label: '응답 중에만 펼침' }, { value: 'always', label: '항상 펼침' }, { value: 'never', label: '항상 접음' }]} onChange={value => set('chatThinkingOpen', value as Settings['chatThinkingOpen'])} /></Row>
            <Row title="도구 호출 표시" hint="요약: 도구를 3개 이상 연달아 부르면 한 상자에 묶습니다. 상세: 도구마다 한 줄씩 보여 줍니다." preview="chatToolMode">
              <Dropdown label="도구 호출 표시" value={settings.chatToolDisplay} options={[{ value: 'summary', label: '요약 (묶어서 스크롤)' }, { value: 'detail', label: '상세 (하나씩 나열)' }]} onChange={value => set('chatToolDisplay', value as Settings['chatToolDisplay'])} /></Row>
            <Advanced>
              {!phone && <Row title="입력창 최대 높이" hint="긴 글을 쓸 때 입력창이 늘어나는 한계입니다. (120–600px)" preview="chatComposer">{number('chatComposerMax', 120, 600, 10)}</Row>}
              <Row title="도구 호출 펼쳐 보기" hint="Bash/Edit 같은 도구 카드를 처음부터 펼쳐 둡니다. 끄면 눌러서 엽니다." preview="chatTools">{toggle('chatToolsOpen')}</Row>
              <Row title="부드러운 스트리밍" hint="응답을 글자 단위로 이어서 보여 줍니다. 끄면 받는 대로 바로 표시합니다. 시스템의 ‘동작 줄이기’가 켜져 있으면 적용되지 않습니다." preview="chatStream">{toggle('chatSmoothStream')}</Row>
            </Advanced>
          </Group>
          {!phone && <Group title="Diff">
            <Row title="diff 글꼴 크기" preview="diffSize">{number('fontSize', 8, 40)}</Row>
            <Row title="diff 글꼴" hint="이 컴퓨터에 설치된 글꼴만 목록에 나옵니다. 비우면 터미널 글꼴을 따릅니다." preview="diffFont">
              <Dropdown label="diff 글꼴" value={settings.diffFont} options={diffFontOptions} onChange={value => set('diffFont', value)} /></Row>
            <Row title="자동 줄바꿈" preview="diffWrap"><input type="checkbox" role="switch" checked={settings.wordWrap} onChange={event => set('wordWrap', event.target.checked)} /></Row>
            <Row title="diff 표시 방식" hint="좁은 패널은 항상 통합 보기로 표시됩니다." preview="diffLayout"><Dropdown label="diff 표시 방식" value={settings.diffLayout} options={[{ value: 'auto', label: '자동' }, { value: 'inline', label: '한 줄로 (통합)' }, { value: 'split', label: '좌우 비교' }]} onChange={value => set('diffLayout', value as Settings['diffLayout'])} /></Row>
            <Advanced>
              <Row title="diff 글꼴 이름 직접 입력" hint="목록에 없는 글꼴 이름을 입력할 때 씁니다." preview="diffName">
                <input type="text" value={settings.diffFont} maxLength={200} placeholder={settings.terminalFont || 'JetBrains Mono'} aria-label="diff 글꼴 직접 입력" onChange={event => set('diffFont', event.target.value)} /></Row>
              <Row title="변경 없는 구간 접기" hint="채팅의 코드 변경 카드에서 바뀌지 않은 줄을 접어 둡니다." preview="diffFold">{toggle('diffFoldUnchanged')}</Row>
              {settings.diffFoldUnchanged && <Row title="변경 주변 표시 줄 수" hint="접힌 구간 둘레에 남기는 줄 수입니다. (1–20)" preview="diffContext">{number('diffContextLines', 1, 20)}</Row>}
              <Row title="오른쪽 패널 너비" hint="오류, 피드백, 플러그인 패널의 너비입니다. 왼쪽 경계를 끌어서도 바꿀 수 있고, 더블클릭하면 전체 너비로 넓힙니다. (320–1600px)" preview="diffWidth">{number('reviewWidth', 320, 1600, 10)}</Row>
            </Advanced>
          </Group>}
          <Group title="상태 표시">
            <Row title="사용량 % 색상" hint="사용률에 따라 초록 → 노랑 → 빨강으로 바꿉니다. 끄면 80% 이상만 경고색입니다." preview="usage">
              {toggle('usageColors')}
            </Row>
            <Row title="사용량 모양" hint="상태바의 사용량 숫자 표시입니다. 막대는 숫자 아래 줄을 긋고, 알약은 막대 없이 둥근 칸에 넣습니다." preview="usage">
              <Dropdown label="사용량 모양" value={settings.usageStyle} options={[{ value: 'bar', label: '막대' }, { value: 'text', label: '알약' }]} onChange={value => set('usageStyle', value as Settings['usageStyle'])} />
            </Row>
            {!phone && <Row title="12시간제 시계" hint="오전/오후로 표시합니다." preview="clock12">{toggle('clock12h')}</Row>}
            {!phone && <Row title="시계에 초 표시" hint="켜면 1초마다 갱신합니다." preview="clockSec">{toggle('clockSeconds')}</Row>}
          </Group>
          <Group title="동작">
            <Row title="새 탭 기본 모드" hint="새 탭 메뉴와 런처에서 AI 에이전트를 채팅으로 열지 터미널(CLI)로 열지 정합니다." preview={false}>
              <Dropdown label="새 탭 기본 모드" value={settings.defaultMode} options={[{ value: 'chat', label: '채팅' }, { value: 'cli', label: '터미널 (CLI)' }]} onChange={value => set('defaultMode', value as Settings['defaultMode'])} /></Row>
            {!phone && <p className="setting-note">사이드바의 X는 프로젝트, 탭, pane을 닫기 전에 항상 확인합니다. 아래 설정은 단축키와 pane 안의 닫기에 적용됩니다.</p>}
            {!phone && <Row title="실행 중인 터미널 닫기 확인" hint="실행 중인 터미널 pane을 닫기 전에 한 번 더 묻습니다." preview={false}>{toggle('confirmClose')}</Row>}
            {!phone && <Row title="채팅 닫기 확인" hint="응답 중인 채팅 pane을 닫기 전에 한 번 더 묻습니다." preview={false}>{toggle('confirmCloseChat')}</Row>}
            {!phone && <Row title="프로젝트 닫기 확인" hint="단축키로 실행 중인 터미널/채팅이 있는 프로젝트를 닫기 전에 한 번 더 묻습니다." preview={false}>{toggle('confirmCloseProject')}</Row>}
          </Group>
        </SectionFrame>}
        {shown('terminal') && <SectionFrame label="터미널" searching={searching}>
          <ShellSetting settings={settings} set={set} />
          <p className="setting-note">글꼴, 커서, 줄 간격은 {goTo('appearance', '외관')}에서 바꿉니다.</p>
          <Row title="터미널 벨" hint="프로그램이 벨(BEL)을 울릴 때의 동작입니다. 에이전트 알림은 ‘AI 툴’ 설정을 따릅니다.">
            <Dropdown label="터미널 벨" value={settings.terminalBell} options={[{ value: 'off', label: '끔' }, { value: 'visual', label: '화면 깜빡임' }, { value: 'sound', label: '소리' }]} onChange={value => set('terminalBell', value as Settings['terminalBell'])} /></Row>
          <Row title="선택하면 바로 복사" hint="드래그로 선택한 글자를 클립보드에 자동 복사합니다.">{toggle('copyOnSelect')}</Row>
          <Row title="오른쪽 클릭으로 붙여넣기" hint="오른쪽 클릭으로 붙여넣습니다. 선택한 글자가 있으면 대신 복사합니다.">{toggle('rightClickPaste')}</Row>
          <Row title="Option 키를 Meta로 사용" hint="macOS에서 Option+키를 Esc 접두 입력(Alt/Meta)으로 보냅니다. 끄면 Option으로 특수 문자를 입력합니다.">{toggle('optionAsMeta')}</Row>
          <Group title="tmux 키 가이드">
            <p className="setting-note">tmux 접두 키(기본 Ctrl+B)를 누르면 다음에 누를 키를 안내합니다. SSH 접속도 같습니다.</p>
            <Row title="가이드 표시" hint="자동: tmux 상태줄이 보일 때만. 항상: 상태줄을 인식하지 못하거나 vim 등에서도 표시.">
              <Dropdown label="tmux 가이드 표시" value={settings.tmuxGuide} options={[{ value: 'auto', label: '자동' }, { value: 'always', label: '항상' }, { value: 'off', label: '끔' }]} onChange={value => set('tmuxGuide', value as Settings['tmuxGuide'])} /></Row>
            {settings.tmuxGuide !== 'off' && <Row title="접두 키 (Ctrl+…)" hint=".tmux.conf에서 바꿨다면 해당 영문 소문자 한 글자(예: a).">
              <input type="text" value={settings.tmuxPrefix} maxLength={1} aria-label="tmux 접두 키 글자" style={{ width: 48, textAlign: 'center' }}
                onChange={event => { const value = event.target.value.toLowerCase(); if (value === '' || /^[a-z]$/.test(value)) set('tmuxPrefix', value); }}
                onBlur={() => { if (!settings.tmuxPrefix) set('tmuxPrefix', defaultSettings.tmuxPrefix); }} /></Row>}
          </Group>
          <Advanced>
            <Row title="스크롤백 줄 수" hint="터미널이 보관하는 이전 출력 줄 수입니다. (500–100,000)">{number('scrollback', 500, 100000)}</Row>
            <Row title="스크롤 속도" hint="마우스 휠/트랙패드 스크롤 배율입니다. (0.5–5)">{number('scrollSensitivity', 0.5, 5, 0.5)}</Row>
            <Row title="더블클릭 단어 구분 문자" hint="더블클릭으로 단어를 선택할 때 경계로 보는 문자입니다.">
              <input type="text" value={settings.wordSeparator} maxLength={64} aria-label="단어 구분 문자" onChange={event => set('wordSeparator', event.target.value)} />
              <button disabled={settings.wordSeparator === defaultSettings.wordSeparator} onClick={() => set('wordSeparator', defaultSettings.wordSeparator)}>기본</button>
            </Row>
          </Advanced>
        </SectionFrame>}
        {shown('status') && <SectionFrame label="상태바" searching={searching}>
          {!searching && <div className="ai-tabs" role="tablist" aria-label="상태 표시줄 종류">
            {([['bar', '하단 상태바', 'info'], ['chat', '채팅 상태 표시줄', 'chat']] as const).map(([id, label, icon]) => <button key={id} role="tab" aria-selected={statusTab === id} onClick={() => setStatusTab(id)}><Icon name={icon} size={14} />{label}</button>)}
          </div>}
          {(searching || statusTab === 'bar') && <Group title={searching ? '하단 상태바' : undefined}>
            <StatusLayoutEditor key="bar" settings={settings} onChange={onChange} onSection={next => { setQuery(''); setSection(next); }} />
          </Group>}
          {(searching || statusTab === 'chat') && <Group title={searching ? '채팅 상태 표시줄' : undefined}>
            <StatusLayoutEditor key="chat" settings={settings} onChange={onChange} chat />
          </Group>}
        </SectionFrame>}
        {shown('ai') && <SectionFrame label="AI 툴" searching={searching}>
          {!searching && <div className="ai-tabs" role="tablist" aria-label="AI 툴 분류">
            {aiTabs.filter(item => item.id !== 'accounts' || accountsHere).map(item => <button key={item.id} role="tab" aria-selected={aiTab === item.id} onClick={() => setAiTab(item.id)}>
              <Icon name={item.icon} size={14} />{item.label}{item.id !== 'common' && item.id !== 'accounts' && (missing.includes(item.id) ? <small>미설치</small> : settings.agentsOff.includes(item.id) && <small>숨김</small>)}
            </button>)}
          </div>}
          {(searching || aiTab === 'common') && <Group title={searching ? '공용' : undefined}>
            <h4 className="setting-group">알림</h4>
            <p className="setting-note">모든 에이전트에 공통입니다. 에이전트마다 끄려면 해당 탭의 ‘알림’을 사용하세요.</p>
            <Row title="에이전트 작업 완료" hint="터미널의 AI 에이전트가 5초 넘게 출력을 멈추면(완료 또는 입력 대기) 알립니다.">{toggle('notifyDone')}</Row>
            <Row title="승인/입력 요청" hint="CLI가 벨(BEL)로 승인/입력을 요청할 때도 알립니다.">{toggle('notifyApproval')}</Row>
            <Row title="ADE 창을 보고 있을 때도 알림" hint="끄면 ADE 창을 쓰는 동안에는 OS 알림을 띄우지 않습니다. 탭과 사이드바에 표시됩니다.">{toggle('notifyLooking')}</Row>
            {!phone && <Row title="창 제목과 작업 표시줄에 표시" hint="확인이 필요한 탭이 있으면 창 제목에 개수를 붙이고, 창이 뒤에 있을 때 Windows 작업 표시줄 아이콘을 깜빡이고 점을 붙입니다(macOS는 Dock 배지)."><input type="checkbox" role="switch" aria-label="창 제목과 작업 표시줄에 표시" checked={settings.attentionBadge} onChange={event => set('attentionBadge', event.target.checked)} /></Row>}
            {!phone && <Row title="알림 소리" hint="알림과 함께 짧은 효과음을 재생합니다. 알림 권한이 없어도 소리는 납니다.">{toggle('notifySound')}</Row>}
            {!phone && settings.notifySound && <>
              <Row title="소리 확장" hint="소리 크기를 최대 200%까지 조절합니다."><input type="checkbox" role="switch" aria-label="소리 확장" checked={settings.soundVolumeExtended} onChange={event => onChange({ ...settings, soundVolumeExtended: event.target.checked, soundVolume: event.target.checked ? settings.soundVolume : Math.min(settings.soundVolume, 100) })} /></Row>
              <Row title="소리 크기" hint={settings.soundVolumeExtended ? '0–200%' : '0–100%'}><input type="range" min={0} max={settings.soundVolumeExtended ? 200 : 100} step={5} value={settings.soundVolume} aria-label="소리 크기" onChange={event => set('soundVolume', Number(event.target.value))} /><span className="range-value">{settings.soundVolume}%</span></Row>
              {soundPicker('완료 소리', '작업이 멈췄을 때 재생합니다.', 'soundDone')}
              {soundPicker('입력 요청 소리', '확인이 필요할 때 재생합니다.', 'soundAttention')}
            </>}
            <h4 className="setting-group">사용량 표시</h4>
            <p className="setting-note">사용량 색은 {goTo('appearance', '외관')}에서 바꿉니다.</p>
            <Advanced>
              <Row title="사용량 갱신 주기" hint="초 단위 (60–600). 조용할 때는 조회 결과를 3분간 재사용합니다. 응답이 끝나면 그 계정을 한 번 다시 읽고, 상태바의 사용량을 누르면 바로 새로고침합니다.">{number('usageRefresh', 60, 600, 10)}</Row>
            </Advanced>
          </Group>}
          {accountsHere && (searching || aiTab === 'accounts') && <Group title={searching ? '여러 계정' : undefined}><AccountsSettings settings={settings} set={set} /></Group>}
          {(searching ? (['claude', 'codex', 'grok'] as const) : aiTab === 'common' || aiTab === 'accounts' ? [] : [aiTab]).map(tab => <Group key={tab} title={searching ? agentNames[tab] : undefined}>{agentBody(tab)}</Group>)}
        </SectionFrame>}
        {shown('chat') && <SectionFrame label="채팅" searching={searching}>
          <Group title="입력">
            <Row title="메시지 전송 키" hint="‘Cmd/Ctrl+Enter’를 고르면 Enter는 줄바꿈이 됩니다. Shift+Enter는 항상 줄바꿈입니다.">
              <Dropdown label="메시지 전송 키" value={settings.chatSendKey} options={[{ value: 'enter', label: 'Enter' }, { value: 'mod-enter', label: 'Cmd/Ctrl+Enter' }]} onChange={value => set('chatSendKey', value as Settings['chatSendKey'])} /></Row>
            {!phone && <Row title="ADE에서 복사한 코드는 참조로 붙여넣기" hint="ADE 편집기에서 여러 줄을(또는 선택 없이 한 줄을) 복사하거나 파일 트리에서 파일을 복사한 뒤 채팅 입력창에 붙여넣으면 내용 대신 @경로#줄 참조가 들어갑니다. 원문은 Ctrl/⌘+Shift+V로 붙여넣습니다."><input type="checkbox" role="switch" aria-label="ADE에서 복사한 코드는 참조로 붙여넣기" checked={settings.chatPasteRefs} onChange={event => set('chatPasteRefs', event.target.checked)} /></Row>}
            <Row title="한글로 친 슬래시 명령 변환" hint="한/영 전환을 잊고 /칟처럼 입력해도 /cle로 읽어 명령 목록에 보여 주고, Tab이나 Enter로 /clear처럼 실제 명령으로 바꿔 줍니다."><input type="checkbox" role="switch" aria-label="한글로 친 슬래시 명령 변환" checked={settings.chatKoreanSlash} onChange={event => set('chatKoreanSlash', event.target.checked)} /></Row>
            <Row title="다음 메시지 제안" hint="답변이 끝나면 이어서 보낼 만한 말을 빈 입력창에 흐리게 보여 줍니다. Tab으로 채우고, 보내기 전에 고칠 수 있습니다. 답변마다 사용량을 조금 더 씁니다. 이미 실행 중인 대화는 다시 시작할 때부터 적용됩니다.">{toggle('promptSuggestions')}</Row>
          </Group>
          <Group title="새 채팅">
            <p className="setting-note">모델과 Effort, Claude의 일반 시작 모드는 {goTo('ai', 'AI 툴', 'claude')}에서 에이전트마다 정합니다. 프로젝트에서 마지막으로 고른 권한 모드(Bypass 포함), 샌드박스, Run Everything이 있으면 그 프로젝트의 새 채팅은 그 값으로 시작합니다.</p>
            <Row title="권한 모드" hint="기본, 편집 자동 승인, 계획, 자동은 Codex와 Grok Build에 적용됩니다. Bypass는 Claude Code와 Codex의 새 ADE 채팅에 적용됩니다.">
              <Dropdown label="새 채팅 권한 모드" value={settings.chatDefaultPermission} options={[{ value: 'default', label: '기본 (매번 확인)' }, { value: 'acceptEdits', label: '편집 자동 승인' }, { value: 'plan', label: '계획 모드' }, { value: 'auto', label: '자동' }, { value: 'bypassPermissions', label: 'Bypass (Claude Code, Codex)' }]} onChange={value => set('chatDefaultPermission', value as Settings['chatDefaultPermission'])} /></Row>
          </Group>
          <Group title="오래 걸리는 작업">
            <Row title="한도 초기화 뒤 이어서 하기" hint="요금제 한도에 걸려 멈춘 채팅을 한도가 초기화되면 자동으로 이어서 진행합니다. 꺼 두어도 멈춘 채팅의 입력창 위에서 채팅마다 켤 수 있습니다. ADE가 켜져 있고 채팅이 열려 있어야 합니다.">{toggle('limitResume')}</Row>
            <Row title="일하는 동안 잠자기 방지" hint="AI 에이전트가 일하는 동안 PC가 저절로 잠들지 않게 합니다. 화면은 꺼질 수 있습니다. 배터리로 쓰는 중이거나 덮개를 닫으면 평소처럼 잠듭니다.">{toggle('keepAwake')}</Row>
          </Group>
          {(!isRemote || can('task/send')) && <Group title="새 작업 보내기">
            <Row title="동시에 일하는 채팅 수" hint="모든 프로젝트에서 일하는 채팅이 이 수 이상이면 새 작업 보내기로 보낸 작업은 기다렸다가 시작합니다. 0이면 기다리지 않습니다. (0–16)">{number('chatConcurrency', 0, 16)}</Row>
          </Group>}
          <Group title="권한 모드 목록">
            <p className="setting-note">각 Provider의 ‘모드 간소화’를 끈 경우에 입력창의 권한 모드 목록에 보일 모드를 고릅니다(간소화가 켜져 있으면 자동, 계획, Bypass만 보입니다). 계획, 자동, Bypass는 항상 보입니다. 지금 쓰는 모드는 숨겨도 그 채팅에서는 계속 보입니다. Grok Build는 에이전트, 질문, 계획만 있습니다.</p>
            {(['claude', 'codex'] as const).flatMap(agent => hideableModes(agent).map(mode => <Row key={`${agent}-${mode}`} title={`${{ claude: 'Claude', codex: 'Codex' }[agent]}: ${permissionLabel(mode, agent)}`} hint={mode === 'default' ? '매번 확인을 받는 모드입니다.' : '파일 편집은 허용하고 명령 실행은 확인하는 모드입니다.'}>
              <input type="checkbox" role="switch" disabled={agent === 'claude' ? settings.claudeSimpleModes : settings.codexSimpleModes} aria-label={`${agent === 'claude' ? 'Claude' : 'Codex'} ${permissionLabel(mode, agent)} 모드 표시`} checked={!(agent === 'claude' ? settings.claudeSimpleModes : settings.codexSimpleModes) && !(settings.chatModesOff?.[agent] ?? []).includes(mode)}
                onChange={event => set('chatModesOff', { ...settings.chatModesOff, [agent]: event.target.checked ? (settings.chatModesOff?.[agent] ?? []).filter(item => item !== mode) : [...new Set([...(settings.chatModesOff?.[agent] ?? []), mode])] })} /></Row>))}
          </Group>
          <Group title="대화">
            <p className="setting-note">글꼴, 너비, 도구 표시 등은 {goTo('appearance', '외관')}에서 바꿉니다.</p>
            <Row title="새 출력 따라가기" hint="맨 아래에 있을 때 새 출력을 따라 내려갑니다. 메시지를 보낼 때는 항상 맨 아래로 이동합니다.">{toggle('chatAutoScroll')}</Row>
          </Group>
          {/* A remote device's own choice (transport.ts): the PC does not keep it, and a change reloads the page. */}
          {!phone && isRemote && can('session/lazy') && <Group title="원격">
            <Row title="데이터 절약" hint="보고 있는 화면만 받습니다. 도구 내용과 지난 대화는 열거나 스크롤할 때 받습니다. 바꾸면 화면을 다시 불러옵니다.">
              <input type="checkbox" role="switch" aria-label="데이터 절약" checked={dataSaverChoice()} onChange={event => setDataSaver(event.target.checked)} /></Row>
          </Group>}
        </SectionFrame>}
        {shown('orchestration') && <SectionFrame label="오케스트레이터" searching={searching}><OrchestratorSettings v1={(!isRemote || orchSettingsHere) && <OrchestrationSection settings={settings} onChange={onChange} />} /></SectionFrame>}
        {shown('scheduler') && <SectionFrame label="스케줄러" searching={searching}>
          <Group title="알림">
            <Row title="방해 금지" hint="이 시간에는 스케줄러 알림을 울리지 않고 모아 두었다가, 끝나는 시각에 몇 건이 왔는지 한 번 알립니다. 받은 보고에는 바로 쌓입니다.">
              <input type="checkbox" role="switch" aria-label="방해 금지" checked={settings.schedQuiet.on} onChange={event => set('schedQuiet', { ...settings.schedQuiet, on: event.target.checked })} /></Row>
            {settings.schedQuiet.on && <Row title="시간" hint="시작과 끝. 자정을 넘겨도 됩니다.">
              <span className="settings-inline"><input type="time" aria-label="방해 금지 시작" value={settings.schedQuiet.from} onChange={event => { if (/^\d\d:\d\d$/.test(event.target.value)) set('schedQuiet', { ...settings.schedQuiet, from: event.target.value }); }} />
              <span>~</span>
              <input type="time" aria-label="방해 금지 끝" value={settings.schedQuiet.to} onChange={event => { if (/^\d\d:\d\d$/.test(event.target.value)) set('schedQuiet', { ...settings.schedQuiet, to: event.target.value }); }} /></span></Row>}
          </Group>
          <Group title="실행 기록">
            <Row title="보관 개수" hint="Command마다 최근 실행을 이만큼 남깁니다. 넘는 기록은 출력과 함께 지웁니다. (20–5000)">{number('schedKeepRuns', 20, 5000, 10)}</Row>
            <Row title="실행당 출력" hint="한 실행의 출력을 이만큼 남깁니다. 넘으면 앞뒤 절반씩 남기고 가운데를 줄입니다. KB 단위 (64–16384)">{number('schedKeepOutputKB', 64, 16384, 64)}</Row>
          </Group>
        </SectionFrame>}
        {shown('git') && <SectionFrame label="Git" searching={searching}>
          <GitSettings settings={settings} set={set} />
          <Group title="파일 트리">
            <Row title="Git 상태 색상" hint="프로젝트 파일 트리에서 .gitignore에 걸리는 파일은 회색, 아직 git에 추가하지 않은 파일은 다홍색, 새로 추가(staged)한 파일은 초록색, 수정한 파일(과 그 폴더)은 파란색으로 표시합니다.">{toggle('treeGitColors')}</Row>
          </Group>
          <Group title="Diff">
            <p className="setting-note">글꼴, 줄바꿈, 표시 방식, 구간 접기는 {goTo('appearance', '외관')}에서 바꿉니다.</p>
            <Row title="공백 변경 무시" hint="줄 앞뒤 공백만 바뀐 줄은 변경으로 표시하지 않습니다.">{toggle('diffIgnoreWhitespace')}</Row>
            <Advanced>
              <Row title="Git 확인 주기" hint="Git 변경은 생기는 즉시 반영됩니다. 감시가 놓친 변경을 다시 확인하는 간격입니다. 초 단위 (10–300)">{number('diffRefresh', 10, 300)}</Row>
              <Row title="diff 계산 제한 시간" hint="큰 파일의 diff 계산을 기다리는 최대 시간입니다. 넘으면 단순 비교로 대체합니다. (1000–20000ms)">{number('diffComputeMs', 1000, 20000, 500)}</Row>
            </Advanced>
          </Group>
        </SectionFrame>}
        {shown('wakatime') && <SectionFrame label="WakaTime" searching={searching}><WakaTimeSettings settings={settings} set={set} onChange={onChange} /></SectionFrame>}
        {shown('plugins') && <SectionFrame label="플러그인" searching={searching}><PluginSettings query={query} /></SectionFrame>}
        {shown('feedback') && <SectionFrame label="피드백" searching={searching}>
          <FeedbackAvailabilityRow />
          <Row title="에이전트 피드백 초안" hint="채팅 에이전트가 피드백 초안을 넣을 수 있게 합니다. 넣은 초안은 직접 열어 검토해야 제출할 수 있습니다.">{toggle('feedbackAgentTool')}</Row>
          <Row title="AI 작성에 화면 정보 포함" hint="'AI로 작성', 'AI로 다듬기'를 누를 때 앱 버전, 열린 pane 종류, 프로젝트 이름, 최근 오류 몇 개를 함께 보냅니다.">{toggle('feedbackAiContext')}</Row>
          <Row title="AI 작성 모델" hint="'AI로 작성', 'AI로 다듬기'에 쓸 Claude 모델입니다. 피드백 화면에서도 바꿀 수 있고, 기본은 Haiku 5.5입니다."><Dropdown label="AI 작성 모델" className="chat-model" value={feedbackModelId(settings.feedbackAiModel)} options={AI_MODELS} onChange={value => set('feedbackAiModel', value as Settings['feedbackAiModel'])} /></Row>
          <Row title="AI 작성 Effort" hint="높을수록 정교하지만 느립니다. 보통(Medium)까지만 고를 수 있습니다. (기본 Low)"><Dropdown label="AI 작성 Effort" className={`chat-effort effort-${feedbackEffort(settings.feedbackAiEffort)}`} value={feedbackEffort(settings.feedbackAiEffort)} options={AI_EFFORTS} onChange={value => set('feedbackAiEffort', value as Settings['feedbackAiEffort'])} /></Row>
        </SectionFrame>}
        {shown('about') && <SectionFrame label="정보" searching={searching}><AboutSettings /><ResetAll onReset={() => onChange(restoreDefaultSettings(settings))} /></SectionFrame>}
        {shown('keys') && <SectionFrame label="단축키" searching={searching}>
          <ShortcutKeys settings={settings} onChange={onChange} />
          {!isRemote && <Row title="둘러보기" hint="처음 실행할 때 보여준 안내를 처음부터 다시 시작합니다."><button onClick={() => { onChange({ ...settings, onboarded: false }); onClose(); }}><Icon name="book" />다시 보기</button></Row>}
        </SectionFrame>}
      </div>
      {appearance && !narrow && <LookPreview id={look || 'theme'} previewTheme={lookTheme} settings={settings} />}
      </div>
      </div>
    </div>
    </lookHover.Provider>
    </settingsQuery.Provider>
  </Modal>;
}

function ShortcutKeys({ settings, onChange }: { settings: Settings; onChange(settings: Settings): void }) {
  const query = useContext(settingsQuery);
  const [editing, setEditing] = useState(''), [note, setNote] = useState('');
  const definitions = [...appKeyDefs.map(def => ({ ...def, keys: defaultKeys(def, undefined, settings.keymap), scope: 'appKeys' as const })), ...chatKeyDefs.map(def => ({ ...def, group: chatKeyGroup(def.id), scope: 'chatKeys' as const }))];
  const current = (def: typeof definitions[number]) => def.scope === 'appKeys' ? appKey(appKeysOf(settings), def.id)! : chatKey(settings.chatKeys, def.id as typeof chatKeyDefs[number]['id']);
  const same = (combo: string, keys: string) => combo === keys || (Boolean(combo) && Boolean(keys) && combosOverlap(combo, keys));
  const changed = definitions.some(def => !same(current(def), def.keys)) || Object.keys(settings.termKeys ?? {}).length > 0;
  const bind = (def: typeof definitions[number], combo: string) => {
    if (combo && settings.chatSendKey === 'mod-enter' && combosOverlap(combo, 'mod+enter')) { setNote('메시지 전송에서 이미 쓰는 단축키입니다.'); return; }
    const clash = combo ? definitions.find(other => (other.scope !== def.scope || other.id !== def.id) && current(other) && combosOverlap(current(other), combo)) : undefined;
    if (clash) { setNote(`"${clash.label}"에서 이미 쓰는 단축키입니다.`); return; }
    const { [def.id]: _drop, ...rest } = settings[def.scope] ?? {};
    const { [def.id]: _term, ...termRest } = settings.termKeys ?? {};
    const back = combo === def.keys || (Boolean(combo) && Boolean(def.keys) && combosOverlap(combo, def.keys)); // '' with no default: the key is taken away
    onChange({ ...settings, [def.scope]: back ? rest : { ...rest, [def.id]: combo }, ...(def.scope === 'appKeys' && back ? { termKeys: termRest } : {}) });
    setEditing(''); setNote('');
  };
  const capture = (event: KeyboardEvent<HTMLButtonElement>, def: typeof definitions[number]) => {
    if (event.nativeEvent.isComposing) return;
    event.preventDefault(); event.stopPropagation();
    if (event.key === 'Escape') { setEditing(''); setNote(''); return; }
    const combo = comboOf(event.nativeEvent); if (!combo) return;
    if (!validCombo(combo) && !(def.scope === 'appKeys' && /^f(?:[1-9]|1[0-9]|2[0-4])$/.test(combo))) { setNote('Ctrl/Alt, ⌘ 중 하나와 함께 누르세요 (Shift는 방향키 같은 키와 함께).'); return; }
    bind(def, combo);
  };
  return <>
    <Row title="키맵" hint={keymaps.find(item => item.id === (settings.keymap ?? 'ade'))?.hint ?? ''}>
      <Dropdown label="키맵" value={settings.keymap ?? 'ade'} options={keymaps.map(item => ({ value: item.id, label: item.label }))} onChange={value => { onChange({ ...settings, keymap: value as Keymap }); setEditing(''); setNote(''); }} /></Row>
    <Row title="단축키 초기화" hint="직접 바꾼 앱과 채팅의 단축키를 모두 지웁니다. 키맵은 그대로입니다."><button type="button" disabled={!changed} onClick={() => { onChange({ ...settings, appKeys: {}, chatKeys: {}, termKeys: {} }); setEditing(''); setNote(''); }}><Icon name="refresh" size={13} />단축키 초기화</button></Row>
    <p className="setting-note">단축키를 클릭한 뒤 새 조합을 누르세요. Esc 또는 다른 곳을 클릭하면 취소합니다.</p>
    {note && <p className="hint" role="alert">{note}</p>}
    {[...new Set(definitions.map(def => def.group))].map(group => {
      const items = definitions.filter(def => def.group === group && queryHit(query, def.label));
      if (!items.length) return null;
      return <div className="shortcut-list setting-block" key={group}>
      <h3>{group}</h3>
      {items.map(def => {
        const id = `${def.scope}:${def.id}`, custom = !same(current(def), def.keys) || (def.scope === 'appKeys' && settings.termKeys?.[def.id] !== undefined);
        return <div key={id} className="setting-hit"><span>{def.label}</span><span className="key-edit">
          <button type="button" className="kbd-edit" aria-label={`${def.label} 단축키 변경`} aria-pressed={editing === id} onClick={() => { setEditing(id); setNote(''); }} onKeyDown={event => editing === id && capture(event, def)} onBlur={() => setEditing('')}>
            {editing === id ? '키를 누르세요…' : current(def) ? <kbd>{def.scope === 'appKeys' ? showAppKey(appKeysOf(settings), def.id) : showCombo(current(def))}</kbd> : <span className="key-none">없음</span>}
          </button>
          <button type="button" disabled={!custom} title={def.keys ? '기본값으로' : '단축키 지우기'} aria-label={`${def.label} 단축키 ${def.keys ? '되돌리기' : '지우기'}`} onClick={() => bind(def, def.keys)}><Icon name="refresh" size={13} /></button>
        </span></div>;
      })}
    </div>;
    })}
  </>;
}
