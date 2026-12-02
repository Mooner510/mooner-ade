import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

test('the remote poller shares one ssh connection per host through a private ControlPath folder', async () => {
  const { sshMuxDir, sshRunCommand } = await import('../apps/local-server/src/ssh-upload.js');
  const os = await import('node:os'), fs = await import('node:fs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-mux-'));
  try {
    assert.equal(sshMuxDir({ platform: 'win32', tmp }), null, 'Windows OpenSSH has no ControlMaster');
    if (process.platform !== 'win32') {
      const dir = sshMuxDir({ tmp });
      assert.equal(dir, path.join(tmp, `ade-ssh-${process.getuid()}`));
      assert.equal(fs.statSync(dir).mode & 0o077, 0);
      fs.chmodSync(dir, 0o755);
      assert.equal(sshMuxDir({ tmp }), null, 'a folder others can enter is not used');
      const args = sshRunCommand('ssh -p 2222 me@host', { mux: '/m' }).args;
      assert.ok(args.includes('ControlMaster=auto') && args.includes('ControlPath=/m/%C') && args.includes('ControlPersist=10m'));
      assert.ok(!args.includes('ControlMaster=no'));
      assert.ok(sshRunCommand('ssh me@host').args.includes('ControlMaster=no'), 'without a folder nothing is shared');
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
