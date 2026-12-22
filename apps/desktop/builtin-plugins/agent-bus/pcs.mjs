// The other PCs as a person sees them: one row per PC on the settings page, with how it stands and the buttons that fix what is wrong.
//
// The app names a PC by the connection: `h:<host>` when this PC connected to it, `d:<device>` when it connected to this one. One PC can have both, and the
// person knows only the PC. So the two are shown as one row, and its buttons write the setting of both. What is allowed is still decided per connection
// (settings.mjs pcEnabled): the name a PC gives itself only groups rows, it never carries permission from one connection to another.
import { createHash } from 'node:crypto';
import { pcEnabled } from './settings.mjs';

// A PC calls itself "ADE - <host name>" when it connects to another one (remote-link.js deviceName), and by its bare host name when it is connected to.
export const pcName = name => String(name ?? '').replace(/^ADE - /, '').trim();
const nameKey = name => pcName(name).replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 40).trim().toLowerCase();

// [{ id, name, scope }] -> [{ name, members }]. Two connections are one PC when they have the same name and run in opposite ways. Two of the same kind with
// one name are different PCs (or an old pairing next to a new one), and nothing says which belongs to which: those stay apart.
export function groupPcs(list) {
  const byName = new Map();
  for (const item of list) { const key = nameKey(item.name) || item.id; byName.set(key, [...(byName.get(key) ?? []), item]); }
  return [...byName.values()].flatMap(items => {
    const out = items.filter(item => item.id.startsWith('h:')), into = items.filter(item => item.id.startsWith('d:'));
    const sets = out.length === 1 && into.length === 1 && items.length === 2 ? [[...out, ...into]] : items.map(item => [item]);
    return sets.map(members => ({ name: pcName(members[0].name) || members[0].id, members }));
  });
}
// The connections of a PC in the order the bus tries them: the ones that are up first, a message link before a window.
export const routeOrder = (members, connected) => [...members].sort((a, b) => connected.has(b.id) - connected.has(a.id) || (b.scope === 'peer') - (a.scope === 'peer'));

// A row's id for its buttons (the page takes letters, digits, `.`, `_` and `-` only). It stands for exactly the connections the row showed.
export const rowId = group => `pc-${createHash('sha256').update(group.members.map(item => item.id).join('\n')).digest('hex').slice(0, 24)}`;

const BUTTON = {
  on: { id: 'pc-on', label: '켜기', primary: true }, all: { id: 'pc-on', label: '모두 켜기', primary: true }, off: { id: 'pc-off', label: '끄기' }, check: { id: 'pc-check', label: '연결 확인' },
  retry: { id: 'pc-retry', label: '다시 연결' }, keep: { id: 'pc-keep', label: '메시지 연결 켜기', primary: true }, forget: { id: 'pc-forget', label: '목록에서 지우기' }
};
const tag = (tone, text) => ({ tone, text });
const noAnswer = code => /TIMEOUT/.test(code);
// What an answer (or none) of the other PC means. `code`: the error code of a request to it.
function trouble(code) {
  if (code === 'REMOTE_OFF') return { tag: tag('warn', '그 PC에서 꺼짐'), detail: '그 PC의 설정 → 플러그인 → 에이전트 버스에서 이 PC를 켜세요. 거기에 PC 목록이 없으면 그 PC의 MoonerADE를 업데이트하세요. 그 전에는 그 PC에 열어 둔 이 PC의 원격 창을 닫고 메시지 연결만 남기면 됩니다.' };
  if (code === 'BUS_OFF') return { tag: tag('warn', '그 PC에서 꺼짐'), detail: '그 PC의 에이전트 버스가 꺼져 있습니다. 그 PC의 설정 → 플러그인에서 켜세요.' };
  if (noAnswer(code)) return { tag: tag('error', '응답 없음'), detail: '연결은 되어 있지만 그 PC가 답하지 않습니다. 절전에서 막 깨어났다면 잠시 뒤 다시 확인하세요.' };
  return { tag: tag('error', '확인 실패'), detail: `그 PC에 물어보지 못했습니다(${code}). 다시 확인해도 같으면 두 PC의 MoonerADE와 원격 접속 플러그인을 업데이트하세요.` };
}

// One PC's row. `state`: { settings, connected: Set of ids, links: Map id -> { state, reason } of the message links this PC keeps, or null when the app does
// not tell, health: id -> { out, back, at } (bus.mjs), refused: id -> time a request of that PC was refused because it is off here, clock }.
export function pcRow(group, { settings, connected, links = null, health = () => null, refused = () => 0, clock }) {
  const { members } = group, on = members.filter(item => pcEnabled(settings, item.id, item.scope)), up = members.filter(item => connected.has(item.id));
  const host = members.find(item => item.id.startsWith('h:')), link = host && links?.get(host.id);
  const mixed = on.length > 0 && on.length < members.length, canKeep = Boolean(links && host && !link && !members.some(item => item.scope === 'peer'));
  const row = (mark, detail, buttons) => ({ id: rowId(group), label: group.name, tag: mark, detail, actions: [...buttons, ...(up.length ? [] : [BUTTON.forget])].filter(Boolean).slice(0, 4) });
  if (!on.length) {
    const at = Math.max(0, ...members.map(item => refused(item.id)));
    // A pairing with control and no message link: "off" is only half of it, since turning it on works just while a window is open. Say so, and which button lasts.
    const windowOnly = members.every(item => item.scope !== 'peer'), how = !windowOnly ? '켜면 두 PC의 에이전트가 서로의 채팅에 메시지를 보낼 수 있습니다.'
      : canKeep ? '메시지 연결이 없습니다. 메시지 연결을 켜면 창 없이도 이어지고, 켜기만 누르면 원격 창이 열려 있을 때만 됩니다.'
      : '메시지 연결이 없습니다. 켜면 원격 창이 열려 있을 때만 됩니다. 창 없이 쓰려면 그 PC의 "다른 PC에 접속"에서 이 PC의 메시지 연결을 켜세요.';
    return row(tag('info', '꺼짐'), `${how}${at ? ` ${clock(at)}에 그 PC가 보낸 요청을 거절했습니다.` : ''}`, [canKeep && BUTTON.keep, canKeep ? { ...BUTTON.on, primary: false } : BUTTON.on]);
  }
  const live = routeOrder(on, connected).filter(item => connected.has(item.id));
  if (up.length && !live.length) return row(tag('warn', '일부만 켜짐'), `지금 이어진 ${up[0].scope === 'peer' ? '메시지 연결' : '원격 창'}에서는 꺼져 있습니다. 모두 켜면 바로 쓸 수 있습니다.`, [BUTTON.all, BUTTON.off]);
  const switches = mixed ? [BUTTON.all, BUTTON.off] : [BUTTON.off];
  if (!live.length) {
    if (link?.state === 'connecting') return row(tag('info', '연결 중'), '그 PC에 연결하고 있습니다. 오래 걸리면 그 PC의 MoonerADE가 켜져 있는지 확인하세요.', [BUTTON.retry, ...switches]);
    if (link) return row(tag('error', '연결 끊김'), link.reason || '그 PC와의 메시지 연결이 끝났습니다.', [BUTTON.retry, ...switches]);
    if (members.some(item => item.id.startsWith('d:') && item.scope === 'peer')) return row(tag('info', '연결 안 됨'), '그 PC가 이 PC로 연결하면 이어집니다. 그 PC의 MoonerADE가 켜져 있는지 확인하세요.', switches);
    return row(tag('info', '연결 안 됨'), `${host ? '그 PC의 원격 창이' : '그 PC에서 이 PC의 원격 창이'} 열려 있을 때만 연결됩니다.${canKeep ? ' 창 없이 쓰려면 메시지 연결을 켜세요.' : host ? '' : ' 창 없이 쓰려면 그 PC의 "다른 PC에 접속"에서 이 PC의 메시지 연결을 켜세요.'}`, [canKeep && BUTTON.keep, ...switches]);
  }
  const known = live.map(item => health(item.id)).find(Boolean), buttons = [BUTTON.check, canKeep && BUTTON.keep, ...switches];
  if (!known) return row(tag('ok', '연결됨'), '연결 확인을 누르면 양쪽에서 메시지를 보낼 수 있는지 봅니다.', buttons);
  if (known.out !== 'ok') { const { tag: mark, detail } = trouble(known.out); return row(mark, detail, [BUTTON.check, noAnswer(known.out) && link && BUTTON.retry, ...switches]); }
  if (!known.back || known.back === 'ok') return row(tag('ok', '사용 가능'), `${known.back ? '두 PC 모두 서로에게 메시지를 보낼 수 있습니다.' : '이 PC에서 그 PC로 보낼 수 있습니다.'} ${clock(known.at)}에 확인했습니다.`, buttons);
  if (known.back === 'old') return row(tag('ok', '사용 가능'), '이 PC에서 그 PC로 보낼 수 있습니다. 반대 방향은 그 PC의 MoonerADE와 이 PC의 원격 접속 플러그인이 최신이어야 확인됩니다.', buttons);
  return row(tag('warn', '한쪽만 가능'), `이 PC에서는 보낼 수 있지만 그 PC에서 이 PC로는 보내지 못했습니다(${known.back}). ${link ? '다시 연결한 뒤' : '그 PC에서 다시 연결한 뒤'} 확인하세요.`, [BUTTON.check, link && BUTTON.retry, ...switches]);
}
