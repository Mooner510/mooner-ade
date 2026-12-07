import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProcessTable, terminalProcesses } from '../apps/local-server/src/terminal-processes.js';
import { createBannerDetector, createQuestionTracker, detectAgent, hasAgentQuestion, resolveAgent, stableTitle } from '../apps/web/src/terminal-agent.ts';

test('terminal processes detect native macOS CLIs, npm wrappers, exec and SSH without prompt false positives', () => {
  const table = parseProcessTable(`
    10 1 /bin/zsh
    11 10 /Users/me/.local/bin/claude --resume
    12 11 /opt/homebrew/bin/codex exec nested
    20 1 /bin/zsh
    21 20 node /opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js
    30 1 /bin/zsh
    31 30 node /opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js
    40 1 /bin/zsh
    41 40 ssh host claude
    50 1 /bin/zsh
    51 50 vim /work/claude-code.md
    52 50 node app.js codex
    60 1 /Users/me/.local/bin/codex
    70 1 "C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\me\\node_modules\\@anthropic-ai\\claude-code\\cli.js"
    80 1 /bin/zsh
    81 80 /Users/me/.local/bin/cursor-agent --use-system-ca /Users/me/.local/share/cursor-agent/versions/2026.10.19-6bbf2c4/index.js
    90 1 /bin/zsh
    91 90 /Users/me/.local/bin/agent --use-system-ca /Users/me/.local/share/cursor-agent/versions/2026.10.19-6bbf2c4/index.js --resume
    92 1 /usr/local/bin/agent --config cursor-agent.json index.js
    93 1 "C:\\Users\\me\\AppData\\Local\\cursor-agent\\versions\\2026.11.11-043ef28\\node.exe" "C:\\Users\\me\\AppData\\Local\\cursor-agent\\versions\\2026.11.11-043ef28\\index.js" acp
    100 1 /bin/zsh
    101 100 /Users/me/.local/bin/grok --resume 7a1c
    110 1 /bin/zsh
    111 110 /Users/me/.local/bin/grok usage --json
    112 1 /Users/me/.local/bin/grok agent stdio
  `);
  const inspect = terminalProcesses(table);
  assert.partialDeepStrictEqual(inspect(10), { agent: 'claude', ssh: false });
  assert.partialDeepStrictEqual(inspect(20), { agent: 'codex', ssh: false });
  assert.partialDeepStrictEqual(inspect(30), { agent: 'claude', ssh: false });
  assert.partialDeepStrictEqual(inspect(40), { agent: null, ssh: true });
  assert.partialDeepStrictEqual(inspect(50), { agent: null, ssh: false });
  assert.partialDeepStrictEqual(inspect(60), { agent: 'codex', ssh: false });
  assert.partialDeepStrictEqual(inspect(70), { agent: 'claude', ssh: false });
  assert.partialDeepStrictEqual(inspect(80), { agent: 'cursor', agentPid: 81, ssh: false });
  assert.partialDeepStrictEqual(inspect(90), { agent: 'cursor', agentPid: 91, ssh: false });
  assert.equal(inspect(92).agent, null);
  assert.equal(inspect(93).agent, 'cursor');
  assert.partialDeepStrictEqual(inspect(100), { agent: 'grok', agentPid: 101, ssh: false });
  assert.equal(inspect(110).agent, null, 'a one-off grok command is not a session');
  assert.equal(inspect(112).agent, null, 'the chat\'s own `grok agent stdio` is not a terminal agent');
  assert.equal(terminalProcesses(table.filter(entry => entry.pid !== 11 && entry.pid !== 12))(10).agent, null);
});

test('ssh spawned by a local agent or git is a tool call, not an ssh terminal', () => {
  const inspect = terminalProcesses(parseProcessTable(`
    10 1 /bin/zsh
    11 10 /Users/me/.local/bin/claude
    12 11 /bin/zsh -c git fetch
    13 12 git fetch
    14 13 ssh git@github.com git-upload-pack repo
    20 1 /bin/zsh
    21 20 git push
    22 21 ssh git@github.com git-receive-pack repo
  `));
  assert.partialDeepStrictEqual(inspect(10), { agent: 'claude', ssh: false });
  assert.partialDeepStrictEqual(inspect(20), { agent: null, ssh: false });
});

test('process evidence wins over stale titles and launchers; exiting clears local agent identity', () => {
  assert.equal(resolveAgent('codex', 'claude', '✳ Claude migration'), 'codex');
  assert.equal(resolveAgent('claude', 'codex', 'Codex'), 'claude');
  assert.equal(resolveAgent(null, 'claude', 'Claude Code'), undefined);
  assert.equal(resolveAgent(undefined, 'codex', '⠋ Claude task'), 'claude');
  assert.equal(resolveAgent(undefined, 'claude', '⠋ Codex'), 'codex');
  assert.equal(resolveAgent(null, 'claude', 'OpenAI Codex'), undefined);
  assert.equal(resolveAgent('codex', 'claude', '⠋ Claude Code'), 'codex');
  assert.equal(resolveAgent(undefined, 'claude', '⠋ Working'), 'claude');
  assert.equal(detectAgent('/work/claude-code'), undefined);
  assert.equal(detectAgent('⠋ Working on codex'), undefined);
  assert.equal(detectAgent('Claude Code'), 'claude');
  assert.equal(detectAgent('OpenAI Codex'), 'codex');
  assert.equal(detectAgent('⠋ Codex'), 'codex');
  assert.equal(detectAgent('✳ OpenAI Codex'), 'codex');
  assert.equal(detectAgent('Cursor Agent - ✅ Ready'), 'cursor');
  assert.equal(detectAgent('cursor-agent'), 'cursor');
  assert.equal(detectAgent('⠋ Fix cursor agent bug'), undefined);
  assert.equal(detectAgent('/work/cursor'), undefined);
  assert.equal(resolveAgent('cursor', 'claude', 'Claude Code'), 'cursor');
});

test('banner detection handles split ANSI sequences and uses the last session in replay', () => {
  const detect = createBannerDetector();
  assert.equal(detect('OpenAI Codex v1\r\nClaude Code v2', true), 'claude');
  assert.equal(detect('Claude Code v2\r\nOpenAI Codex v1', true), 'codex');
  assert.equal(detect('ordinary output'), undefined);
  assert.equal(detect('OpenAI Codex\r\nClau', true), 'codex');
  assert.equal(detect('de Code v2'), 'claude');
  assert.equal(detect('Clau\x1b[3', true), undefined);
  assert.equal(detect('1mde Code v2'), 'claude');
  assert.equal(detect('OpenAI Co', true), undefined);
  assert.equal(detect('dex'), 'codex');
  assert.equal(detect('Claude Code v', true), undefined);
  assert.equal(detect('2', true), undefined);
});

test('banner detection reads the version Claude places with a cursor move instead of a space', () => {
  // Captured from Claude Code 2.1.317's welcome panel over ssh.
  const banner = '\x1b[38;5;174m ▐\x1b[48;5;16m▛███▛█\x1b[12G\x1b[39m\x1b[49m\x1b[1mClaude Code\x1b[24G\x1b[22m\x1b[38;5;246mv2.1.317\r';
  assert.equal(createBannerDetector()(banner, true), 'claude');
  // Split right at the cursor move, as a pty read can deliver it.
  const detect = createBannerDetector(), cut = banner.indexOf('\x1b[24G') + 3;
  assert.equal(detect(banner.slice(0, cut), true), undefined);
  assert.equal(detect(banner.slice(cut)), 'claude');
  // Ordinary text naming the product is still not a banner.
  assert.equal(createBannerDetector()('see Claude Code docs for v', true), undefined);
  assert.equal(createBannerDetector()('Claude Codex2', true), undefined);
});

const codexApproval = `Would you like to run the following command?
  › 1. Yes, proceed (y)
    2. No, and tell Codex what to do differently (esc)
Press enter to confirm or esc to cancel`;
const claudeQuestion = `Which approach should we use?
  ❯ 1. Keep the current implementation
    2. Replace it
Enter to select · ↑/↓ to navigate · Esc to cancel`;

test('agent questions detect Codex action titles, approvals and Claude question controls without treating ordinary answers as questions', () => {
  assert.equal(hasAgentQuestion('', 'Codex — Action Required'), true);
  assert.equal(hasAgentQuestion('│ Action Required │'), true);
  assert.equal(hasAgentQuestion(codexApproval), true);
  assert.equal(hasAgentQuestion(claudeQuestion), true);
  assert.equal(hasAgentQuestion('Do you want to proceed?\n❯ 1. Yes\n  2. No'), true);
  assert.equal(hasAgentQuestion('Do you want to proceed?\n  1. Yes\n❯ 2. No'), true);
  assert.equal(hasAgentQuestion('Choose a value\nEnter to submit · Esc to cancel'), true);
  assert.equal(hasAgentQuestion('Choose a value\nEnter to\nselect · Esc to dismiss'), true);
  assert.equal(hasAgentQuestion('Would you like to try the change?'), false);
  assert.equal(hasAgentQuestion('The Action Required notification is now handled.'), false);
  assert.equal(hasAgentQuestion('❯ Explain the code\n? for shortcuts'), false);
  assert.equal(hasAgentQuestion('Working…', '⠋ Claude Code'), false);
});

test('questions survive focus reports, typing, navigation and blank redraws while the question UI stays present', () => {
  for (const prompt of [codexApproval, claudeQuestion]) {
    const question = createQuestionTracker();
    assert.equal(question.observe(prompt), true);
    for (const data of ['\x1b[I', '\x1b[O', '\x1b[<0;4;2M', 'answer', '\x1b[A', '\x1b[B', '\t', '\x1b\r', '\x1b[200~pasted\rtext\x1b[201~']) {
      question.input(data);
      assert.equal(question.observe(''), true);
      assert.equal(question.observe(prompt), true);
    }
    question.input('\r');
    assert.equal(question.observe(prompt), true);
    assert.equal(question.observe('Working…'), false);
    assert.equal(question.observe(claudeQuestion), true);
  }
});

test('questions clear on dismissal, including shortcut responses, without trusting stale Action Required titles', () => {
  for (const input of ['\r', '\n', '\x1b', '\x03', 'y', 'n', '1', '2']) {
    const question = createQuestionTracker();
    assert.equal(question.observe(claudeQuestion), true);
    question.input(input);
    assert.equal(question.observe('› '), false);
  }
  const question = createQuestionTracker();
  assert.equal(question.observe('', 'Action Required'), true);
  question.input('\r');
  assert.equal(question.observe(codexApproval, 'Action Required'), true);
  assert.equal(question.observe('Working…', 'Action Required'), false);
  assert.equal(question.observe('Done.\n› ', 'Action Required'), false);
  assert.equal(question.observe('', 'Codex'), false);
  assert.equal(question.observe('', 'Action Required'), true);
  question.observe(claudeQuestion);
  question.reset();
  assert.equal(question.observe(''), false);
});

test('completion bells and ordinary completed output never create or latch a question', () => {
  const question = createQuestionTracker();
  assert.equal(question.observe('Done.\x07\n› '), false);
  assert.equal(question.observe('Done.\x07', 'Codex'), false);
  assert.equal(question.observe(claudeQuestion), true);
  // Mouse selection, external approval or CLI cancellation can dismiss a question without a submitted key.
  assert.equal(question.observe('Working…'), false);
  assert.equal(question.observe('Done.\x07\n❯ '), false);
});

test('old approval text above the current composer does not keep a completed terminal in attention', () => {
  const question = createQuestionTracker();
  assert.equal(question.observe(codexApproval), true);
  assert.equal(question.observe(`${codexApproval}\nDone.\n› `, 'Action Required'), false);
  assert.equal(question.observe(`${claudeQuestion}\nDone.\n❯ Explain the changes`), false);
  assert.equal(question.observe(`${codexApproval}\n› Next task\n${claudeQuestion}`), true);
});

test('an agent title keeps its name while the spinner in front of it animates', () => {
  assert.equal(stableTitle('⠂ Optimizing renderer'), 'Optimizing renderer');
  assert.equal(stableTitle('⠐ Optimizing renderer'), 'Optimizing renderer');
  assert.equal(stableTitle('✳ Claude Code'), 'Claude Code');
  assert.equal(detectAgent(stableTitle('✳ Claude Code')), 'claude');
  assert.equal(stableTitle(String.raw`C:\Windows\System32\powershell.exe`), String.raw`C:\Windows\System32\powershell.exe`);
});

test('an ssh terminal keeps its client command line, and image uploads reuse it through sftp', async () => {
  const { sshUploadCommand } = await import('../apps/local-server/src/ssh-upload.js');
  const inspect = terminalProcesses(parseProcessTable(`
    40 1 /bin/zsh
    41 40 ssh -p 2222 me@host claude
  `));
  assert.equal(inspect(40).sshCommand, 'ssh -p 2222 me@host claude');
  const upload = sshUploadCommand(String.raw`"C:\Windows\System32\OpenSSH\ssh.exe" -tt -L 8080:localhost:80 -i "C:\Users\me\.ssh\my key" -p2222 -l me -J jump -o ServerAliveInterval=30 host tmux attach`);
  assert.equal(upload.binary, String.raw`C:\Windows\System32\OpenSSH\sftp.exe`);
  assert.ok(upload.args.indexOf('BatchMode=yes') < upload.args.indexOf('ServerAliveInterval=30'));
  assert.deepEqual(upload.args.slice(upload.args.indexOf('LogLevel=ERROR') + 1),
    ['-i', String.raw`C:\Users\me\.ssh\my key`, '-P', '2222', '-o', 'User=me', '-J', 'jump', '-o', 'ServerAliveInterval=30', '-b', '-', 'host']);
  assert.equal(sshUploadCommand('ssh ssh://me@host:22').args.at(-1), 'sftp://me@host:22');
  assert.equal(sshUploadCommand('ssh me@host').binary, 'sftp');
  assert.equal(sshUploadCommand('ssh -p'), null);
});

test('the remote agent comes from the output: banner or agent title starts it, the empty exit title ends it', async () => {
  const { createRemoteAgent } = await import('../apps/local-server/src/remote-agent.js');
  const remote = createRemoteAgent();
  assert.equal(remote.feed('mooner@server:~$ claude\r\n'), false);
  assert.equal(remote.feed('\x1b]0;✳ Claude Code\x07'), true);
  assert.equal(remote.agent, 'claude');
  assert.equal(remote.feed('\x1b]0;✳ Fix the login bug\x07 working…'), false);
  assert.equal(remote.agent, 'claude');
  assert.equal(remote.feed('bye\x1b]0;\x07\x1b[?25h'), true);
  assert.equal(remote.agent, null);
  // A banner split across chunks is still seen.
  remote.feed(' OpenAI Co'); remote.feed('dex (v0.50)');
  assert.equal(remote.agent, 'codex');
  remote.reset();
  assert.equal(remote.agent, null);
  remote.feed('\x1b[1m Claude Code\x1b[22m v2.1.3\r\n');
  assert.equal(remote.agent, 'claude');
});
