import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const out = resolve(process.argv[2] ?? join(root, 'tmp', 'ade-cli-package'));
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const engines = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).engines;
const runtime = createRequire(join(root, 'apps/local-server/package.json'));
const ptyRuntime = createRequire(runtime.resolve('node-pty/package.json'));

mkdirSync(out, { recursive: true });
const stage = mkdtempSync(join(out, '.pack-'));
try {
  const files = [
    'apps/ade-cli/ade.mjs', 'apps/ade-cli/hub.mjs', 'apps/ade-cli/host.mjs', 'apps/ade-cli/link.mjs', 'apps/ade-cli/wire.mjs', 'apps/ade-cli/hosts.mjs',
    'apps/ade-cli/client.mjs', 'apps/ade-cli/conversations.mjs', 'apps/ade-cli/claude-code.mjs', 'apps/ade-cli/desktop-mcp.mjs',
    'apps/desktop/src/vendor/noise.js', 'apps/local-server/src/pty-safety.js', 'apps/local-server/src/shells.js'
  ];
  for (const file of files) {
    mkdirSync(dirname(join(stage, file)), { recursive: true });
    cpSync(join(root, file), join(stage, file));
  }
  cpSync(join(root, 'apps/ade-cli/README.md'), join(stage, 'README.md'));
  cpSync(join(root, 'LICENSE'), join(stage, 'LICENSE'));
  const dependencies = {};
  for (const name of ['node-pty', 'ws', 'node-addon-api']) {
    const manifest = (name === 'node-addon-api' ? ptyRuntime : runtime).resolve(name + '/package.json');
    const info = JSON.parse(readFileSync(manifest, 'utf8'));
    const source = dirname(manifest);
    if (name !== 'node-addon-api') dependencies[name] = info.version;
    cpSync(source, join(stage, 'node_modules', name), {
      recursive: true, dereference: true,
      // Keep the published prebuilds. Linux builds the PTY for itself at install time.
      filter: file => !file.endsWith('.pdb') && !(name === 'node-pty' && file === join(source, 'build'))
    });
  }
  for (const arch of ['arm64', 'x64']) {
    const helper = join(stage, 'node_modules', 'node-pty', 'prebuilds', `darwin-${arch}`, 'spawn-helper');
    if (existsSync(helper)) chmodSync(helper, 0o755);
  }
  writeFileSync(join(stage, 'package.json'), JSON.stringify({
    name: '@mooner/ade-cli', version, type: 'module', license: 'GPL-3.0-only', engines,
    bin: { ade: 'apps/ade-cli/ade.mjs' }, files: ['apps'],
    dependencies, bundleDependencies: ['node-pty', 'ws']
  }, null, 2));

  // nosemgrep: javascript.lang.security.audit.spawn-shell-true.spawn-shell-true -- Windows needs a shell to run npm.cmd; every argument is a fixed string
  const pack = spawnSync('npm', ['pack', '--ignore-scripts', '--json', '--cache', '.npm-cache'], {
    cwd: stage, encoding: 'utf8', shell: process.platform === 'win32'
  });
  if (pack.error) throw pack.error;
  if (pack.status !== 0) throw new Error(pack.stderr || 'npm pack failed.');
  const [{ filename }] = JSON.parse(pack.stdout);
  const output = join(out, 'ade-cli.tgz');
  renameSync(join(stage, filename), output);
  console.log(output);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
