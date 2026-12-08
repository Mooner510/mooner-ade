// stands in for the claude executable of a rig chat: the same arguments plus PROBE_EXTRA (space separated), stdio passed through
import { spawn } from 'node:child_process';
const extra = (process.env.PROBE_EXTRA || '').split(' ').filter(Boolean);
const child = spawn(process.env.PROBE_CLAUDE, [...process.argv.slice(2), ...extra], { stdio: 'inherit', env: process.env });
child.on('exit', code => process.exit(code ?? 0));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => child.kill(sig));
