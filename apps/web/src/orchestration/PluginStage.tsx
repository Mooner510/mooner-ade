// A plugin's view of the orchestration screen (plugin API v5 `ui.orchestration`, docs/PLUGINS.md "오케스트레이션 화면"): the "무대", one more way to see the
// board beside the canvas and the list. Its code runs in a sandboxed frame (apps/local-server/src/orch-stage-frame.js) with no network, cookies or storage;
// this side fetches its files (`plugins/ui-files`), hands them over, and from then on sends what it draws (stage-bridge.ts) and hears back only requests to
// focus or open something, which open the same drawers the canvas opens. Answering and approving stay in those drawers, drawn by ADE.
// The orchestrator's answer (hud.ts) is the stage's to draw here, as the orchestrator's speech; its fading follows the same rules, decided on this side.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSyncExternalStore } from 'react';
import { modelFamilies } from '../chat-model';
import { usePluginsState } from '../PluginSettings';
import { call, can, isRemote } from '../transport';
import { fontsNow, themeNow } from '../UiFrame';
import { hudSeen, hudView, type HudExchange } from './hud';
import { reducedMotion } from './motion';
import { parseStageMessage, stageBoard, stageEvents, stageStream, STAGE_BRIDGE, type StageBoard } from './stage-bridge';
import type { Board, Orchestrator } from './store';
import type { Topic, Turn } from './topics';

export type StageScreen = { id: string; name: string; version: string };
type Files = { id: string; entry: string; version: string; files: { path: string; type: string; text?: string; data?: string }[] };

// The screens the PC's plugins offer, for the view switch. Asked again when the window's plugins change (approve, turn off, update), and on focus (a window
// of another PC hears of no plugin change).
let screens: StageScreen[] = [], asked = 0;
const subs = new Set<() => void>();
function readScreens() {
  if (!can('plugins/ui')) return;
  const mine = ++asked;
  void call<{ screens: StageScreen[] }>('plugins/ui').then(value => {
    if (mine !== asked) return;
    const next = Array.isArray(value?.screens) ? value.screens : [];
    if (JSON.stringify(next) === JSON.stringify(screens)) return;
    screens = next; for (const sub of subs) sub();
  }, () => {});
}
export function useStageScreens(): StageScreen[] {
  const plugins = usePluginsState();
  const key = isRemote ? '' : JSON.stringify(plugins?.plugins.map(item => [item.id, item.hash, item.state, item.orchestration?.name ?? null]) ?? null);
  useEffect(() => { readScreens(); }, [key]);
  useEffect(() => { addEventListener('focus', readScreens); return () => removeEventListener('focus', readScreens); }, []);
  return useSyncExternalStore(listener => { subs.add(listener); return () => { subs.delete(listener); }; }, () => screens);
}

// The theme the stage paints with: the app's variables, and every model family's and agent's colour (its characters wear those).
function stageTheme() {
  const css = getComputedStyle(document.documentElement), extra: Record<string, string> = {};
  for (const family of modelFamilies) extra[`--model-${family}`] = css.getPropertyValue(`--model-${family}`).trim();
  for (const agent of ['claude', 'codex', 'cursor', 'grok']) { const value = css.getPropertyValue(`--brand-${agent}`).trim(); if (value) extra[`--brand-${agent}`] = value; }
  return { ...themeNow(), ...extra };
}

type Props = {
  screen: StageScreen; orch: Orchestrator; board: Board; topics: readonly Topic[]; turns: readonly Turn[]; max: number; active: boolean;
  hud: HudExchange | null; where: string; onHud(next: HudExchange): void;
  onRunner(id: string): void; onPick(topicId: string, tab?: string, task?: string): void; onConversation(): void;
  // The stage did not come up (its files, its bridge version, no answer): the screen goes back to its own view and says so.
  onFail(message: string): void;
};
const READY_MS = 5_000;

export const PluginStage = memo(function PluginStage(props: Props) {
  const { screen, orch, board, topics, turns, max, active, hud, where, onHud, onFail } = props;
  const frame = useRef<HTMLIFrameElement>(null);
  const [files, setFiles] = useState<Files | null>(null), [ready, setReady] = useState(false), [, tick] = useState(0);
  const booted = useRef(false), sentBoard = useRef<StageBoard | null>(null);
  const latest = useRef(props); latest.current = props;
  // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration -- target is a sandboxed frame with an opaque origin, "*" is the only possible target
  const post = useCallback((type: string, extra: object = {}) => frame.current?.contentWindow?.postMessage({ ade: 1, stage: 1, type, ...extra }, '*'), []);
  const init = useCallback((value: Files | null) => {
    if (!value || !booted.current) return;
    post('init', { files: value.files, entry: value.entry, theme: stageTheme(), fonts: fontsNow(), reducedMotion: reducedMotion() });
  }, [post]);

  useEffect(() => {
    let gone = false;
    setFiles(null); setReady(false); booted.current = false; sentBoard.current = null;
    call<Files>('plugins/ui-files', { id: screen.id }).then(value => { if (!gone) { setFiles(value); init(value); } }, (error: Error) => { if (!gone) latest.current.onFail(`${screen.name} 화면을 불러오지 못했어요: ${error.message}`); });
    return () => { gone = true; };
  }, [screen.id, screen.version, screen.name, init]);
  // A stage that never says it is ready is not left blank.
  useEffect(() => {
    if (ready) return;
    const timer = window.setTimeout(() => latest.current.onFail(`${screen.name} 화면이 응답하지 않아요.`), READY_MS);
    return () => window.clearTimeout(timer);
  }, [ready, screen.id, screen.name]);

  const filesRef = useRef(files); filesRef.current = files;
  useEffect(() => {
    const look = () => {
      const { hud: item, active: front, onHud: tell } = latest.current;
      if (item?.done && item.seenAt === null && front && document.hasFocus() && document.visibilityState === 'visible') tell(hudSeen(item, Date.now()));
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      const message = parseStageMessage(event.data);
      if (!message) return;
      const { onRunner, onPick, onConversation, board: now, topics: all } = latest.current;
      if (message.type === 'boot') { booted.current = true; init(filesRef.current); }
      else if (message.type === 'ready') {
        if (message.bridge !== STAGE_BRIDGE) latest.current.onFail(`${screen.name} 화면이 이 ADE와 맞지 않아요. 플러그인을 업데이트하세요.`);
        else { sentBoard.current = null; setReady(true); }
      } else if (message.type === 'activity') look();
      else if (message.kind === 'runner' && message.id && now.runners.some(item => item.id === message.id)) onRunner(message.id);
      else if (message.kind === 'task' && message.id) {
        const topic = all.find(item => item.subs.some(sub => sub.task?.id === message.id));
        if (topic) onPick(topic.id, undefined, message.id);
      } else if (message.kind === 'orchestrator' || message.kind === 'conversation') onConversation();
    };
    // The answer counts as seen by any input on this side too (the composer, the drawers), as it does over the canvas (HudStream).
    const events = ['pointerdown', 'keydown', 'wheel'] as const;
    window.addEventListener('message', onMessage);
    for (const name of events) window.addEventListener(name, look, { passive: true, capture: true });
    return () => { window.removeEventListener('message', onMessage); for (const name of events) window.removeEventListener(name, look, { capture: true }); };
  }, [init, screen.name]);

  // The board: sent when it changes, with what happened since the last one as motion.
  const value = useMemo(() => stageBoard(orch, board, topics, turns, max), [orch, board, topics, turns, max]);
  useEffect(() => {
    if (!ready) return;
    const events = stageEvents(sentBoard.current, value);
    post('board', { value });
    if (events.length) post('events', { value: events });
    sentBoard.current = value;
  }, [ready, value, post]);
  // The orchestrator's answer and where it stands in its fading; drawn again at each change of phase.
  const now = Date.now(), view = hudView(hud, now), stream = stageStream(hud, view, where);
  const streamKey = JSON.stringify(stream && { ...stream, opacity: view.phase === 'fade' ? view.until : 1 });
  useEffect(() => { if (ready) post('stream', { value: stream }); }, [ready, streamKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (view.until === null) return;
    // During a fade the stage is told a few times a second (it draws the opacity it gets); otherwise at the next change.
    const wait = view.phase === 'fade' ? 200 : Math.max(0, view.until - Date.now()) + 16;
    const timer = window.setTimeout(() => tick(n => n + 1), wait);
    return () => window.clearTimeout(timer);
  });
  useEffect(() => { if (ready) post('visible', { value: active }); }, [ready, active, post]);
  // A theme change reaches the stage at once.
  useEffect(() => {
    if (!ready) return;
    const observer = new MutationObserver(() => post('theme', { theme: stageTheme() }));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-scheme', 'data-theme', 'style'] });
    return () => observer.disconnect();
  }, [ready, post]);
  // sandbox without allow-same-origin: the frame cannot reach the app's cookies, storage or DOM.
  return <div className="orch-stage" data-ready={ready || undefined}>
    <iframe ref={frame} title={screen.name} sandbox="allow-scripts" src="/orch-stage-frame.html" onLoad={() => init(filesRef.current)} />
  </div>;
});
