// `pnpm test`: the whole suite, but only a few at a time on this machine. Several agents work in their own worktrees at once and each runs the full suite
// at the start and the end; every run boots dozens of servers, so a dozen of them together (a load average above 50 was measured) made every run, and
// everything else on the Mac, slow enough to fail on timeouts. A run takes one of a few slots (a folder in the OS temp dir naming the pid that holds it,
// a dead pid's slot is free) and waits for one when they are all taken. A single file (`node --test tests/x.test.mjs`) needs no slot.
//   node scripts/test.mjs [node --test arguments...]     default: tests/*.test.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const defaultSlots = (cpus = os.availableParallelism?.() ?? os.cpus().length) => Math.max(1, Math.min(3, Math.floor(cpus / 4)));
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

// Takes a free slot (or null when all are held by live runs). `root` holds one folder per slot: <root>/<n>/pid.
export function takeSlot(root, slots, { pid = process.pid, isAlive = alive } = {}) {
  fs.mkdirSync(root, { recursive: true });
  for (let n = 0; n < slots; n += 1) {
    const dir = path.join(root, String(n));
    try { fs.mkdirSync(dir); } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      // The run that made the folder writes its pid a moment later: no pid yet means "taken just now" (unless it has stayed empty, then its run died in between).
      let holder = 0;
      try { holder = Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8').trim()); } catch { if (Date.now() - (fs.statSync(dir, { throwIfNoEntry: false })?.mtimeMs ?? 0) < 10_000) continue; }
      if (holder && isAlive(holder)) continue;
      // Its run is gone. A rename is atomic, so only one waiter moves the old folder away and then makes the new one; the others look at the next slot.
      const stale = `${dir}.stale-${pid}-${Math.random().toString(36).slice(2)}`;
      try { fs.renameSync(dir, stale); } catch { continue; }
      fs.rmSync(stale, { recursive: true, force: true });
      try { fs.mkdirSync(dir); } catch { continue; }
    }
    fs.writeFileSync(path.join(dir, 'pid'), String(pid));
    return { dir, release: () => fs.rmSync(dir, { recursive: true, force: true }) };
  }
  return null;
}

async function main() {
  const root = path.join(os.tmpdir(), 'ade-test-slots'), slots = Number(process.env.ADE_TEST_SLOTS) || defaultSlots();
  // A wait that never ends would hang `pnpm check`: after 30 minutes (ADE_TEST_WAIT_MINUTES) the run starts anyway, without a slot.
  const giveUpAfter = (Number(process.env.ADE_TEST_WAIT_MINUTES) || 30) * 60;
  let slot = takeSlot(root, slots), waited = 0;
  while (!slot && waited < giveUpAfter) {
    if (waited === 0) console.error(`다른 테스트 실행이 ${slots}개 돌고 있어 끝나길 기다립니다(ADE_TEST_SLOTS=${slots}).`);
    await new Promise(resolve => setTimeout(resolve, 1000)); waited += 1;
    slot = takeSlot(root, slots);
  }
  if (waited) console.error(`${waited}초 기다린 뒤 ${slot ? '시작합니다' : '자리 없이 시작합니다'}.`);
  const files = process.argv.slice(2);
  const child = spawn(process.execPath, ['--test', ...(files.length ? files : fs.readdirSync('tests').filter(name => name.endsWith('.test.mjs')).map(name => path.join('tests', name)))], { stdio: 'inherit' });
  const stop = signal => () => child.kill(signal);
  process.on('SIGINT', stop('SIGINT')); process.on('SIGTERM', stop('SIGTERM'));
  child.on('exit', (code, signal) => { slot?.release(); process.exit(code ?? (signal ? 1 : 0)); });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
