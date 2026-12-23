// Stands in for the app in tests/app-recovery.test.mjs: uses recovery.js the way main.js does, and does what the file `order` in its folder says.
//   node recovery-app.mjs <folder>
import fs from 'node:fs';
import path from 'node:path';
import { setupRecovery } from '../../apps/desktop/src/recovery.js';

const root = process.argv[2], order = path.join(root, 'order'), { on: first = true, ...options } = JSON.parse(fs.readFileSync(path.join(root, 'options.json'), 'utf8'));
let on = first;
const recovery = setupRecovery({ userData: root, node: process.execPath, wanted: () => on, direct: true, ...options });
recovery.sync();
fs.appendFileSync(path.join(root, 'runs.jsonl'), `${JSON.stringify({ pid: process.pid, at: Date.now(), recovered: recovery.recovered })}\n`);
const end = Date.now() + 60_000; // nothing is left behind when a test fails
setInterval(() => {
  let said = '';
  try { said = fs.readFileSync(order, 'utf8'); fs.rmSync(order); } catch { /* no order */ }
  if (said === 'off') { on = false; recovery.sync(); }
  if (said === 'quit' || said === 'restart' || Date.now() > end) { recovery.ended({ restart: said === 'restart' }); process.exit(0); }
}, 20);
