import assert from 'node:assert/strict';
import test from 'node:test';
import { claudeLiveCost, claudeRequestCost } from '../apps/local-server/src/claude-live-cost.js';

const near = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-10, `${value} != ${expected}`);

test('Claude request prices distinguish model, cache write duration, fast mode and the Haiku prompt tier', () => {
  const usage = {
    input_tokens: 1_000_000, output_tokens: 1_000_000, cache_read_input_tokens: 1_000_000,
    cache_creation_input_tokens: 2_000_000,
    cache_creation: { ephemeral_5m_input_tokens: 1_000_000, ephemeral_1h_input_tokens: 1_000_000 },
  };
  near(claudeRequestCost('claude-fable-5-2[1m]', usage), 74.2);
  near(claudeRequestCost('claude-fable-5-2', { ...usage, speed: 'fast', inference_geo: 'us' }), 163.24);
  near(claudeRequestCost('claude-opus-5-5', usage), 37.2);
  near(claudeRequestCost('claude-haiku-5-5', { cache_read_input_tokens: 100_000, output_tokens: 1000 }), 0.0015);
  near(claudeRequestCost('claude-haiku-5-5', { cache_read_input_tokens: 100_000, input_tokens: 1, output_tokens: 1000 }), 0.0075005);
  assert.equal(claudeRequestCost('opus', usage), null);
});

test('live request estimates are deduplicated and carried through an open sidechain and process handoff', () => {
  const live = claudeLiveCost();
  const stream = (type, fields, parent_tool_use_id) => live.note({ type: 'stream_event', parent_tool_use_id, event: { type, ...fields } });
  live.attach(true);
  stream('message_start', { message: { id: 'main', model: 'claude-fable-5-2', usage: { cache_read_input_tokens: 100_000 } } });
  stream('message_start', { message: { id: 'child', model: 'claude-haiku-5-5', usage: { input_tokens: 10_000 } } }, 'agent');
  stream('message_delta', { usage: { output_tokens: 1000 } });
  const early = { type: 'assistant', message: { id: 'main', model: 'claude-fable-5-2', usage: { output_tokens: 2 } } };
  live.note(early);
  near(live.estimate(), 0.061);

  live.confirm();
  live.note(early);
  near(live.estimate(), 0.001);

  const restored = claudeLiveCost();
  restored.attach(false, JSON.parse(JSON.stringify(live.snapshot())));
  restored.note({ type: 'stream_event', parent_tool_use_id: 'agent', event: { type: 'message_delta', usage: { output_tokens: 2000 } } });
  near(restored.estimate(), 0.002);
  restored.confirm();
  assert.equal(restored.estimate(), 0);
});
