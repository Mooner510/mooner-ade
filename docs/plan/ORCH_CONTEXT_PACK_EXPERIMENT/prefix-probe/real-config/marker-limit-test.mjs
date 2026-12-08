// Three turns in one stream-json session whose first message carries its own cache_control marker (constant lead-in block): the second request fails with 400 'A maximum of 4 blocks with cache_control may be provided. Found 5.'
import { spawn } from 'node:child_process';
const SP = process.argv[2]; // scratch dir holding stub-mcp-config.json, w5/ (work dir) and cfg-real/ (config dir); ANTHROPIC_BASE_URL optional
const c = spawn('C:/Users/hsung/.local/bin/claude.exe', ['-p','--input-format','stream-json','--output-format','stream-json','--verbose','--model','claude-haiku-5-5','--effort','low','--permission-mode','bypassPermissions','--mcp-config',`${SP}/stub-mcp-config.json`], { cwd: `${SP}/w5`, env: { ...process.env, CLAUDE_CONFIG_DIR: `${SP}/cfg-real`, CLAUDE_CODE_ARTIFACT: '0', CLAUDE_CODE_MODEL_CAPABILITIES: '-mid_conv_system', ...(process.env.ANTHROPIC_BASE_URL && { ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL }) }, stdio: ['pipe','pipe','pipe'] });
const turns = [[{type:'text',text:'Task from ADE (constant lead-in).',cache_control:{type:'ephemeral',ttl:'1h'}},{type:'text',text:'Reply with exactly: one'}],'Run the Bash command: echo hi  -- then reply done.','Reply with: two'];
let k = 0, buf = '';
const send = t => c.stdin.write(JSON.stringify({type:'user',message:{role:'user',content: typeof t==='string'?[{type:'text',text:t}]:t}})+'\n');
c.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0,i); buf = buf.slice(i+1); try { const m = JSON.parse(l); if (m.type==='result') { console.log('RESULT', m.subtype, 'err', m.is_error, String(m.result).slice(0,300), JSON.stringify(m.usage).slice(0,200)); k++; if (k<turns.length) send(turns[k]); else c.stdin.end(); } } catch {} } });
c.stderr.on('data', d => console.log('ERR', String(d).slice(0,400)));
c.on('close', () => process.exit(0)); send(turns[0]); setTimeout(()=>c.kill(), 90000);
