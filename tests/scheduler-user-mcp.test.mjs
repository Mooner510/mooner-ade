import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readUserMcpServers } from '../apps/local-server/src/scheduler/user-mcp.js';

test('the scheduler reads the user\'s own HTTP MCP servers: user scope, .mcp.json, local scope (the later wins), env filled, stdio left out', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-user-mcp-'));
  try {
    const root = path.join(dir, 'proj');
    await fs.mkdir(root);
    const stateFile = path.join(dir, '.claude.json');
    await fs.writeFile(stateFile, JSON.stringify({
      mcpServers: {
        onestore: { type: 'http', url: 'https://mcp.example/mcp', headers: { Authorization: 'Bearer ${TOKEN}' } },
        shell: { type: 'stdio', command: 'x', args: [] },
        legacy: { command: 'npx', args: ['mcp-remote'] },
        'bad name': { type: 'http', url: 'https://x.example' }
      },
      projects: { [root]: { mcpServers: { onestore: { type: 'http', url: 'https://local.example/mcp' } } }, '/other': { mcpServers: { wiki: { type: 'http', url: 'https://wiki.example/mcp' } } } }
    }));
    await fs.writeFile(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { tracker: { type: 'http', url: '${HOST:-https://t.example}/mcp' } } }));
    const user = await readUserMcpServers({ stateFile, env: { TOKEN: 'abc' } });
    assert.deepEqual([...user.keys()], ['onestore']);
    assert.deepEqual(user.get('onestore').userHttp, { url: 'https://mcp.example/mcp', headers: { Authorization: 'Bearer abc' } });
    const project = await readUserMcpServers({ stateFile, root, env: {} });
    assert.deepEqual([...project.keys()].sort(), ['onestore', 'tracker']);
    assert.equal(project.get('onestore').userHttp.url, 'https://local.example/mcp');
    assert.equal(project.get('tracker').userHttp.url, 'https://t.example/mcp');
    assert.equal((await readUserMcpServers({ stateFile: path.join(dir, 'none.json') })).size, 0);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
