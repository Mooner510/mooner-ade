// builds a scratch CLAUDE_CONFIG_DIR with the user's real skills, plugins, settings and user-scope MCP servers, signed in with the isolated test login (nothing of the real ~/.claude is written)
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const out = process.argv[2], real = path.join(os.homedir(), '.claude'), iso = path.join(os.homedir(), '.ade-test', 'agents', 'claude');
const BS = String.fromCharCode(92);
fs.rmSync(out, { recursive: true, force: true, maxRetries: 5 }); fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(path.join(iso, '.credentials.json'), path.join(out, '.credentials.json'));
for (const d of ['plugins', 'skills']) fs.cpSync(path.join(real, d), path.join(out, d), { recursive: true });
fs.copyFileSync(path.join(real, 'settings.json'), path.join(out, 'settings.json'));
// absolute paths inside the plugin registry point to the copy (JSON escapes a backslash as two)
const swap = (t, a, b) => t.split(a).join(b);
const fix = f => { if (!fs.existsSync(f)) return; let t = fs.readFileSync(f, 'utf8'); const esc = s => s.split(BS).join(BS + BS), fwd = s => s.split(BS).join('/');
  t = swap(t, esc(real), esc(out)); t = swap(t, fwd(real), fwd(out)); fs.writeFileSync(f, t); };
for (const f of ['installed_plugins.json', 'known_marketplaces.json']) fix(path.join(out, 'plugins', f));
const isoJson = JSON.parse(fs.readFileSync(path.join(iso, '.claude.json'), 'utf8')), realJson = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8'));
isoJson.mcpServers = realJson.mcpServers;
fs.writeFileSync(path.join(out, '.claude.json'), JSON.stringify(isoJson));
const stillReal = ['installed_plugins.json', 'known_marketplaces.json'].filter(f => fs.existsSync(path.join(out, 'plugins', f)) && fs.readFileSync(path.join(out, 'plugins', f), 'utf8').includes('.claude' + BS + BS + 'plugins') && !fs.readFileSync(path.join(out, 'plugins', f), 'utf8').includes(out.split(BS).join(BS + BS)));
console.log('done', fs.readdirSync(out).join(','), 'synced skills', fs.readdirSync(path.join(out, 'skills', 'synced')).length, 'unfixed', stillReal);
