import { execFile } from 'node:child_process';
import { promisify, stripVTControlCharacters } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { MESSAGE_LIMIT } from './conversations.mjs';

const execute = promisify(execFile);
const timeout = 4 * 60_000;

export async function runClaudeCode(store, signal, log) {
  while (!signal.aborted) {
    const task = store.claimCode();
    if (!task) {
      await delay(1000, undefined, { signal });
      continue;
    }
    try {
      const memory = store.getProfile().memory;
      const prompt = memory ? `ADE CLI device memory:\n${memory}\n\nIncoming message:\n${task.text}` : task.text;
      const args = ['--print', '--output-format', 'json', '--tools', '', '--strict-mcp-config',
        '--mcp-config', '{"mcpServers":{}}', ...(task.session ? ['--resume', task.session] : [])];
      const resultPromise = execute('claude', args, { timeout, signal, maxBuffer: 1024 * 1024, windowsHide: true });
      resultPromise.child.stdin.on('error', () => {});
      resultPromise.child.stdin.end(prompt);
      const { stdout } = await resultPromise;
      const result = JSON.parse(stdout);
      if (result.is_error || typeof result.result !== 'string' || !/^[0-9a-f-]{36}$/i.test(result.session_id)) {
        throw new Error('Claude Code returned an invalid response.');
      }
      const clean = stripVTControlCharacters(result.result).replace(/[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]/gu, '');
      const reply = Buffer.byteLength(clean) > MESSAGE_LIMIT
        ? Buffer.from(clean).subarray(0, MESSAGE_LIMIT - 40).toString('utf8').replace(/\uFFFD$/u, '') + '\n[Reply truncated]'
        : clean;
      store.reply('code', task.id, reply, result.session_id);
    } catch (error) {
      store.failCode(task.id);
      if (!signal.aborted) log(error.code === 'ENOENT'
        ? 'Claude Code is not on PATH. Install and sign in to the official CLI on this host.'
        : 'Claude Code could not reply. Check its login and workspace settings on this host.');
    }
  }
}
