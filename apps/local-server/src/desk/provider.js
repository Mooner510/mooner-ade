// Which Provider a new chat of the desk runs on (docs/DESK.md "Provider"): the first of the usual order whose plan still has room, so work goes on when one
// is nearly used up. What the user names in their words ("코덱스로 해줘") goes before that. Only a new chat is chosen for: a chat keeps the one it has.
export const PROVIDERS = ['claude', 'codex', 'grok'];
export const PROVIDER_NAME = { claude: 'Claude', codex: 'Codex', grok: 'Grok' };
const SPAN = { session: 5 * 3_600_000, weekly: 7 * 86_400_000 }, WINDOW_NAME = { session: '5시간', weekly: '주간' };
// Tight: less than this is left, or what is left would not last to the reset at an even pace by more than half.
export const TIGHT = { left: 15, pace: 50 };

// What is left of the plan window that runs out first: { key, used, left, pace }, or null when nothing is known. `pace`: the share left against the share of time left.
export function roomOf(windows, at) {
  const rooms = (windows ?? []).filter(item => SPAN[item.key] && Number.isFinite(item.percent)).map(item => {
    if (item.resetsAt > 0 && item.resetsAt <= at) return { key: item.key, used: 0, left: 100, pace: 100 }; // a reading from before the reset
    const left = Math.max(0, 100 - item.percent), time = item.resetsAt > at ? Math.min(1, (item.resetsAt - at) / SPAN[item.key]) : 1;
    return { key: item.key, used: Math.round(item.percent), left, pace: Math.min(100, left / Math.max(time, 0.01)) };
  });
  return rooms.sort((a, b) => Math.min(a.left, a.pace) - Math.min(b.left, b.pace))[0] ?? null;
}
const tight = room => !!room && (room.left < TIGHT.left || room.pace < TIGHT.pace);

const NAMES = { claude: 'claude(?:\\s*code)?|클로드', codex: 'codex|코덱스', grok: 'grok(?:\\s*build)?|그록' };
const SAID = Object.entries(NAMES).map(([agent, names]) => [agent, new RegExp(`(?:${names})\\s*(?:(?:으?로|한테|에게)\\s*(?:해|시켜|시킬|맡겨|맡길|진행|작업|만들어|고쳐|조사|돌려|부탁)|(?:use|with|using)\\b)|\\b(?:use|with|using)\\s+(?:${names})\\b`, 'i')]);
export const askedProvider = text => SAID.find(([, said]) => said.test(String(text ?? '')))?.[0] ?? null;

// options: the Providers that are installed and signed in, [{ agent, paid, windows }]. -> { agent, why? }; `why` is said to the user when it is not the usual one.
export function chooseProvider(options, { text = '', now }) {
  const list = PROVIDERS.flatMap(agent => options.find(item => item.agent === agent) ?? []).map(item => ({ ...item, room: item.paid ? null : roomOf(item.windows, now) }));
  const asked = askedProvider(text);
  if (asked && list.some(item => item.agent === asked)) return { agent: asked };
  const usual = list[0];
  if (!usual) return { agent: 'claude' };
  if (!tight(usual.room)) return { agent: usual.agent };
  // Another one is taken only when its room is known: an API key is paid by use, and an unread plan may be used up too.
  const others = list.slice(1).filter(item => item.room), best = others.find(item => !tight(item.room)) ?? others.filter(item => item.room.left > usual.room.left + 10).sort((a, b) => b.room.left - a.room.left)[0];
  return best ? { agent: best.agent, why: `${PROVIDER_NAME[usual.agent]} ${WINDOW_NAME[usual.room.key]} 한도를 ${usual.room.used}% 써서 ${PROVIDER_NAME[best.agent]}에 맡겼습니다.` } : { agent: usual.agent };
}
