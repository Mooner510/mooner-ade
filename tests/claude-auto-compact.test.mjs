import test from 'node:test';
import assert from 'node:assert/strict';
import { CLI_MIN_WINDOW, chatCompactSettings, compactFromContextUsage, modelSettingsFor, parseTokenAmount, resolveAutoCompact, writeAutoCompact } from '../apps/local-server/src/claude-auto-compact.js';

test('parseTokenAmount accepts numbers and k/M suffixes', () => {
  assert.equal(parseTokenAmount(350000), 350000);
  assert.equal(parseTokenAmount('350k'), 350000);
  assert.equal(parseTokenAmount('1M'), 1_000_000);
  assert.equal(parseTokenAmount('auto'), 'auto');
  assert.equal(parseTokenAmount('off'), null);
});

test('resolveAutoCompact uses modelSettings and caps at max window', () => {
  const settings = { modelSettings: { 'claude-sonnet-5-5': { autoCompactWindow: 350000 } } };
  assert.deepEqual(resolveAutoCompact({ settings, model: 'claude-sonnet-5-5', maxWindow: 1_000_000 }), { window: 350000, maxWindow: 1_000_000, auto: false, source: 'modelSettings' });
  assert.equal(resolveAutoCompact({ settings, model: 'claude-sonnet-5-5', maxWindow: 200_000 }), null);
  assert.equal(resolveAutoCompact({ settings: { ...settings, autoCompactEnabled: false }, model: 'claude-sonnet-5-5', maxWindow: 1_000_000 }), null);
});

test('auto mode leaves the window to Claude Code (no estimate, no separate gauge)', t => {
  // A test run from inside an ADE chat inherits the window ADE handed to that chat's CLI; the case is about nothing being set.
  const saved = { CLAUDE_CODE_AUTO_COMPACT_WINDOW: process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, DISABLE_AUTO_COMPACT: process.env.DISABLE_AUTO_COMPACT };
  delete process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW; delete process.env.DISABLE_AUTO_COMPACT;
  t.after(() => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  const resolved = resolveAutoCompact({ settings: {}, env: {}, model: 'claude-sonnet-5-5', maxWindow: 1_000_000 });
  assert.equal(resolved, null);
  const explicit = { modelSettings: { 'claude-sonnet-5-5': { autoCompactWindow: 'auto' } }, autoCompactWindow: 350000 };
  assert.equal(resolveAutoCompact({ settings: explicit, env: {}, model: 'claude-sonnet-5-5', maxWindow: 1_000_000 }), null, 'a model set to auto wins over a global number');
});

test('writeAutoCompact saves what /autocompact saves and validates the window', async () => {
  const { mkdtemp, readFile, writeFile, rm } = await import('node:fs/promises');
  const os = await import('node:os'), path = await import('node:path');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ade-autocompact-'));
  try {
    await writeFile(path.join(dir, 'settings.json'), JSON.stringify({ theme: 'dark', modelSettings: { other: { autoCompactWindow: 200000 } } }));
    assert.equal(await writeAutoCompact(dir, 'claude-sonnet-5-5[1m]', '350k'), 350000);
    let saved = JSON.parse(await readFile(path.join(dir, 'settings.json'), 'utf8'));
    assert.deepEqual(saved.modelSettings, { other: { autoCompactWindow: 200000 }, 'claude-sonnet-5-5': { autoCompactWindow: 350000 } });
    assert.equal(saved.theme, 'dark');
    assert.equal(await writeAutoCompact(dir, 'claude-sonnet-5-5', 'auto'), 'auto');
    saved = JSON.parse(await readFile(path.join(dir, 'settings.json'), 'utf8'));
    assert.equal(saved.modelSettings['claude-sonnet-5-5'].autoCompactWindow, 'auto');
    await assert.rejects(writeAutoCompact(dir, 'claude-sonnet-5-5', '50k'), /100k ~ 1000k.*50k/);
    await assert.rejects(writeAutoCompact(dir, 'claude-sonnet-5-5', '2M'), /2000k/);
    // No window is known yet (catalog not arrived): a value above 200k must still save.
    assert.equal(await writeAutoCompact(dir, 'claude-sonnet-5-5', '500k'), 500000);
    await assert.rejects(writeAutoCompact(dir, 'claude-sonnet-5-5', 'abc'));
    await writeAutoCompact(dir, null, '300k');
    assert.equal(JSON.parse(await readFile(path.join(dir, 'settings.json'), 'utf8')).autoCompactWindow, 300000);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a chat\'s own window comes before every setting, and 0 turns auto compact off for that chat', () => {
  const settings = { autoCompactWindow: 150000, modelSettings: { 'claude-sonnet-5-5': { autoCompactWindow: 350000 } } }, model = 'claude-sonnet-5-5';
  assert.deepEqual(resolveAutoCompact({ settings, env: {}, model, maxWindow: 1_000_000, chatWindow: 388_000 }), { window: 388_000, maxWindow: 1_000_000, auto: false, source: 'chat' });
  assert.deepEqual(resolveAutoCompact({ settings: { autoCompactEnabled: false }, env: {}, model, maxWindow: 1_000_000, chatWindow: 388_000 })?.window, 388_000, 'the chat\'s file turns it on again');
  assert.equal(resolveAutoCompact({ settings, env: {}, model, maxWindow: 1_000_000, chatWindow: 0 }), null, 'off for this chat');
  assert.equal(resolveAutoCompact({ settings, env: {}, model, maxWindow: 200_000, chatWindow: 388_000 }), null, 'at the model\'s own window: the CLI\'s call, no second gauge');
  assert.equal(resolveAutoCompact({ settings, env: { DISABLE_AUTO_COMPACT: '1' }, model, maxWindow: 1_000_000, chatWindow: 388_000 }), null, 'the environment switch still turns it off');
  assert.equal(resolveAutoCompact({ settings, env: {}, model, maxWindow: 1_000_000, chatWindow: undefined })?.source, 'modelSettings', 'no window of its own: as before');
  assert.equal(resolveAutoCompact({ settings, env: {}, model, maxWindow: 1_000_000, chatWindow: null })?.source, 'modelSettings');

  // What goes into the chat's --settings file.
  assert.deepEqual(chatCompactSettings(undefined), {});
  assert.deepEqual(chatCompactSettings(null), {});
  assert.deepEqual(chatCompactSettings(0), { autoCompactEnabled: false });
  assert.deepEqual(chatCompactSettings(388_000), { autoCompactEnabled: true, autoCompactWindow: 388_000 });
  assert.deepEqual(chatCompactSettings(60_000), { autoCompactEnabled: true, autoCompactWindow: CLI_MIN_WINDOW }, 'the CLI takes no smaller window (it ignores one)');
  // Seen with the real CLI: a runner on a 1M model started without its window, because the model's window was guessed as 200k before the first reply.
  assert.deepEqual(chatCompactSettings(2_000_000), { autoCompactEnabled: true, autoCompactWindow: 2_000_000 }, 'handed over whatever the model: the CLI caps it at the model\'s own window');
  assert.deepEqual(chatCompactSettings(-5), {});
});

test('the CLI\'s own answer (get_context_usage) is the window the gauge is drawn against, "auto" included', () => {
  // Seen with the real CLI: 1M until the first reply, then 400k from an experiment, while settings.json says nothing or "auto".
  assert.deepEqual(compactFromContextUsage({ maxTokens: 400_000, autocompactSource: 'experiment', isAutoCompactEnabled: true }, 1_000_000), { window: 400_000, maxWindow: 1_000_000, auto: true, source: 'experiment' });
  assert.deepEqual(compactFromContextUsage({ maxTokens: 350_000, autocompactSource: 'env', isAutoCompactEnabled: true }, 1_000_000), { window: 350_000, maxWindow: 1_000_000, auto: false, source: 'env' });
  assert.equal(compactFromContextUsage({ maxTokens: 350_000, autocompactSource: 'settings' }, 1_000_000).auto, false);
  // The model's whole window, or auto compact off: nothing to draw.
  assert.equal(compactFromContextUsage({ maxTokens: 1_000_000, autocompactSource: 'model-default', isAutoCompactEnabled: true }, 1_000_000), null);
  assert.equal(compactFromContextUsage({ maxTokens: 400_000, isAutoCompactEnabled: false }, 1_000_000), null);
  // ADE's idea of the model's window is a guess (200k for an alias before the first reply); the CLI's window cannot be above the model's.
  assert.equal(compactFromContextUsage({ maxTokens: 400_000, autocompactSource: 'experiment', isAutoCompactEnabled: true }, 200_000), null);
  // An answer that cannot be read is no answer.
  for (const bad of [undefined, null, 'x', {}, { maxTokens: 'big' }, { maxTokens: 0 }]) assert.equal(compactFromContextUsage(bad, 1_000_000), undefined);
});
