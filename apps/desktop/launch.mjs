import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { brandBundle, icon, signBundle } from './brand.mjs';
import { buildHaptic } from './haptic-build.mjs';
import { buildKeychainGuard } from './keychain-build.mjs';

const require = createRequire(import.meta.url);
let executable = require('electron');
const { productName } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

// macOS reads the Dock name from the app bundle, not Electron's app.setName().
if (process.platform === 'darwin') {
  const source = path.resolve(executable, '../../..');
  const { version } = require('electron/package.json');
  const folder = path.join(import.meta.dirname, 'dist', `electron-${version}`);
  const bundle = path.join(folder, `${productName}.app`);
  const plist = path.join(bundle, 'Contents/Info.plist');
  const ready = path.join(folder, '.ready');
  // Not com.mooner.ade: the installed app's privacy grants belong to that id and to its signature, which this ad hoc copy would replace.
  const bundleId = 'com.mooner.ade.dev';
  const stamp = createHash('sha256').update(readFileSync(icon)).update(bundleId).digest('hex');
  executable = path.join(bundle, 'Contents/MacOS/Electron');
  if (!existsSync(ready) || readFileSync(ready, 'utf8') !== stamp) {
    mkdirSync(folder, { recursive: true });
    // cpSync can't overwrite the framework symlinks of a stale bundle, so rebuild it from scratch.
    rmSync(bundle, { recursive: true, force: true });
    cpSync(source, bundle, { recursive: true, verbatimSymlinks: true });
    brandBundle(bundle, productName, bundleId);
    signBundle(bundle, '-');
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', bundle], { stdio: 'inherit' });
    writeFileSync(ready, stamp);
  }
  const info = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' }));
  assert.equal(info.CFBundleName, productName);
  assert.equal(info.CFBundleDisplayName, productName);
  assert.ok(existsSync(executable));
} else if (process.platform === 'win32') {
  const source = path.dirname(executable);
  const { version } = require('electron/package.json');
  const folder = path.join(import.meta.dirname, 'dist', `electron-${version}-win32-${process.arch}`);
  const ready = path.join(folder, '.ready');
  executable = path.join(folder, `${productName}.exe`);
  if (!existsSync(ready)) {
    cpSync(source, folder, { recursive: true });
    renameSync(path.join(folder, 'electron.exe'), executable);
    writeFileSync(ready, '');
  }
  assert.ok(existsSync(executable));
}

// The renamed executable makes Electron report app.isPackaged, so point the server at the Node running this launcher
// instead of the bundled runtime/ that only exists in packaged builds.
// Trackpad haptics (macOS): without the Xcode command line tools the helper cannot be built and the app just runs without them.
let haptic = '';
if (process.platform === 'darwin') {
  try { buildKeychainGuard(path.join(import.meta.dirname, 'dist', 'keychain-interaction.node')); } catch { console.warn('키체인 모듈을 만들지 못했습니다. 보안 저장소 없이 실행합니다.'); }
  try { haptic = buildHaptic(path.join(import.meta.dirname, 'dist', 'haptic')); } catch { console.warn('햅틱 헬퍼를 만들지 못했습니다(Xcode 명령줄 도구 필요). 햅틱 없이 실행합니다.'); }
}
const env = { ...process.env, ADE_NODE: process.env.ADE_NODE || process.execPath, ...haptic && { ADE_HAPTIC: haptic } };
const child = spawn(executable, [import.meta.dirname, ...process.argv.slice(2)], { env, stdio: 'inherit', windowsHide: false });
child.once('error', error => { console.error(error); process.exitCode = 1; });
child.once('exit', code => process.exit(code ?? 1));
for (const signal of ['SIGINT', 'SIGTERM', 'SIGUSR2']) process.on(signal, () => child.kill(signal));
