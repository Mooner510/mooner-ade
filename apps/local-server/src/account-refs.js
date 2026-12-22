import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

// Saved settings and records named the CLI's own login 'cli' until every login became an account (agent-accounts.js). This puts the account's id in its place:
// the app settings (accounts runners may use, credit), each orchestration (its runners and spending rules), the queue and the scheduler's workflows.
// Run at every start before those files are read; a file with nothing to move is not written. Chats move their own when they open (chat.js).
const AGENTS = ['claude', 'codex', 'grok'];
const object = value => value && typeof value === 'object' && !Array.isArray(value);

// `value` with every 'cli' that names an account replaced. `idOf(agent)`: the account's id, or null while it is not known (left as it is).
export function withMovedAccounts(value, idOf, agent = null) {
  if (Array.isArray(value)) return value.map(item => withMovedAccounts(item, idOf, agent));
  if (!object(value)) return value;
  const own = AGENTS.includes(value.agent) ? value.agent : agent, out = {};
  for (const [key, item] of Object.entries(value)) {
    const pair = /^(claude|codex|grok):cli$/, named = pair.exec(key), id = named && idOf(named[1]);
    let next;
    if (key === 'account' && item === 'cli' && own) next = idOf(own) ?? item;
    else if (typeof item === 'string' && pair.test(item)) { const to = item.split(':')[0]; next = idOf(to) ? `${to}:${idOf(to)}` : item; }
    // { claude: ['cli', ...] } (accounts runners may use) and { claude: { cli: rule } } (credit).
    else if (AGENTS.includes(key) && Array.isArray(item)) next = [...new Set(item.map(entry => entry === 'cli' ? idOf(key) ?? entry : withMovedAccounts(entry, idOf, key)))];
    else if (AGENTS.includes(key) && object(item) && object(item.cli) && idOf(key)) { const { cli, ...others } = item; next = { [idOf(key)]: cli, ...others }; }
    else next = withMovedAccounts(item, idOf, own);
    out[id ? `${named[1]}:${id}` : key] = next;
  }
  return out;
}

export async function moveAccountRefs(dataRoot, idOf) {
  if (!AGENTS.some(agent => idOf(agent))) return [];
  const orchestration = path.join(dataRoot, 'orchestration'), moved = [];
  const files = [path.join(dataRoot, 'app-state.json'), path.join(orchestration, 'queue.json'), path.join(orchestration, 'index.json'),
    ...(await fs.readdir(path.join(orchestration, 'o')).catch(() => [])).map(id => path.join(orchestration, 'o', id, 'ledger.json')), ...['workflows.json', 'schedules.json', 'state.json'].map(name => path.join(dataRoot, 'scheduler', name))];
  for (const file of files) {
    const text = await fs.readFile(file, 'utf8').catch(() => '');
    if (!/["':]cli"/.test(text)) continue;
    let data; try { data = JSON.parse(text); } catch { continue; }
    // Only the orchestration part of the app's settings names accounts ('cli' is a mode and a permission elsewhere in it).
    const isApp = file.endsWith('app-state.json');
    if (isApp && !data?.settings?.orchestration) continue;
    const next = isApp ? { ...data, settings: { ...data.settings, orchestration: withMovedAccounts(data.settings.orchestration, idOf) } } : withMovedAccounts(data, idOf);
    if (JSON.stringify(next) === JSON.stringify(data)) continue;
    const tmp = `${file}.${randomUUID()}.tmp`, { mode } = await fs.stat(file);
    try { await fs.writeFile(tmp, JSON.stringify(next), { mode: mode & 0o777 }); await fs.rename(tmp, file); moved.push(file); }
    finally { await fs.rm(tmp, { force: true }); }
  }
  return moved;
}
