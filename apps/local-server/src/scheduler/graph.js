// Runs one workflow (docs/SCHEDULER.md "워크플로"): the graph from its start node, every path at once where a node fans out, until no path is left.
// An error in any node (after its retries) stops every path and the run goes on from the failure node, which reads ${failure.*}; with no failure
// node, or an error on the failure path, the run fails. A finish node ends the run as it says (a failure finish does not go to the failure node;
// a success finish on the failure path ends the run well). A person's stop is never a failure.
// The nodes that do work (AI, shell, ADE, issue nodes) are the executor's (`actions[type](node, { context, log, onStop, run })` -> { output, answer,
// exit, issue? }, or a throw); this module is the flow: branches, loops, waits, questions for a person, joins.
import { fault } from '../files.js';
import { evaluate, parseJsonText } from './conditions.js';
import { nextRun } from './cron.js';
import { applyOp, listOf, substitute } from './template.js';
import { WORKING } from './model.js';

export const TYPE_WORD = {
  start: '시작', failure: '실패', ai: 'AI 지시', session: 'AI 세션 열기', shell: '셸 실행', ade: 'ADE 조작', branch: '분기', loop: '반복', wait: '기다림',
  ask: '묻기', notify: '알림', set: '값 저장', join: '합류', finish: '완료',
  'issue.find': '이슈 찾기', 'issue.save': '이슈 저장', 'issue.remove': '이슈 지우기', 'issue.note': '이슈 기록', 'issue.ask': '이슈에 질문', 'issue.draft': '초안 넣기'
};
const OUTPUT_KEEP = 256 * 1024;
const clip = (text, max) => { const value = String(text ?? ''); return value.length > max ? `${value.slice(0, max - 1)}…` : value; };
// What the log and messages call a node: its own label, its name, else its kind (never the inner id).
export const nodeLabel = node => node.label || node.name || TYPE_WORD[node.type] || node.type;

// The items of a loop's "each": a JSON array in the text (or its last ```json block), else the comma or line separated items.
export function loopItems(text) {
  const parsed = parseJsonText(text);
  if (parsed && Array.isArray(parsed.value)) return parsed.value;
  return listOf(text);
}

// `run`: the run's record; `write(line)` adds to the run's log; `nodeLog(nodeId)` -> a writer for one node's own output ({ write, close });
// `progress(nodes, vars)` keeps the run's record of its nodes; `asks`: the executor's table of questions waiting for a person
// (`${runId}\0${nodeId}` -> answer({ option | text })); `resume`: { nodes, vars, from: [node ids] } of a run a restart cut off.
export function runGraph({ workflow, run, actions, store, host, write, nodeLog, progress, now, setTimer, clearTimer, zone = '', asks = new Map(), resume = null, trigger = {}, issue = null, input = null, procOn = () => false }) {
  const byId = new Map(workflow.nodes.map(node => [node.id, node]));
  const out = (id, handle) => workflow.edges.filter(edge => edge.from === id && edge.handle === handle);
  const incoming = id => workflow.edges.filter(edge => edge.to === id);
  const context = { nodes: {}, vars: Object.fromEntries(workflow.vars.map(item => [item.name, item.value])), state: {}, issue, input, loop: null, failure: null, trigger, now, zone };
  const look = () => ({ ...context, procOn, text: value => substitute(value, context) });
  const nodes = {}, taken = new Map(), loops = new Map();
  let stopWhy = '', timedOut = false, current = null, saving = null;
  const mark = (id, change) => {
    nodes[id] = { ...nodes[id], ...change };
    if (!saving) { saving = setTimer(() => { saving = null; void progress({ ...nodes }, { ...context.vars }); }, 250); saving.unref?.(); }
  };
  const keep = async (key, change) => store.stateApply(workflow.id, key, change);
  const sleep = (phase, ms) => new Promise(resolve => {
    if (phase.halted) { resolve(false); return; }
    const timer = setTimer(() => { phase.cancels.delete(cancel); resolve(true); }, ms); timer.unref?.();
    const cancel = () => { clearTimer(timer); resolve(false); };
    phase.cancels.add(cancel);
  });
  const halt = (phase, result) => {
    if (phase.halted) return;
    phase.halted = true; phase.result ??= result;
    for (const cancel of [...phase.cancels]) cancel();
    phase.cancels.clear();
  };
  // An error of a node: the phase stops and remembers which node and why (the failure node reads it).
  const fail = (phase, node, error, output = '') => {
    if (phase.halted) return;
    phase.failedId = node.id;
    phase.failure = { node: nodeLabel(node), nodeId: node.id, type: node.type, error: clip(error, 2000), output: clip(String(output ?? '').slice(-4000), 4000), at: String(now()) };
    phase.error = `"${nodeLabel(node)}": ${clip(error, 300)}`;
    halt(phase, 'failed');
  };

  // One run of a node that does work, its retries included. Answers the handle to leave by, or null (the path ends; the phase may have halted).
  async function work(phase, node) {
    const action = actions[node.type];
    if (!action) { fail(phase, node, '이 노드를 실행할 수 없습니다.'); return null; }
    let lastError = null, lastOutput = '';
    for (let attempt = 0; attempt <= node.retry.count; attempt++) {
      if (phase.halted) return null;
      if (attempt) { await write(`  ${node.retry.delaySec}초 뒤 다시 시도합니다(${attempt}/${node.retry.count}).`); if (!await sleep(phase, node.retry.delaySec * 1000)) return null; }
      mark(node.id, { attempts: attempt + 1 });
      const log = nodeLog(node.id), stops = new Set();
      const onStop = fn => { stops.add(fn); const cancel = () => fn(stopWhy || (timedOut ? 'timeout' : 'stopped')); phase.cancels.add(cancel); return () => { stops.delete(fn); phase.cancels.delete(cancel); }; };
      try {
        const result = await action(node, { context, log, onStop, run, mark: change => mark(node.id, change), phase }) ?? {};
        await log.close();
        if (phase.halted) return null;
        const output = String(result.output ?? ''), answer = String(result.answer ?? output);
        if (node.name) context.nodes[node.name] = { status: 'done', exit: result.exit ?? null, output: output.slice(-OUTPUT_KEEP), answer: answer.slice(-OUTPUT_KEEP) };
        if (result.issue && (!context.issue || result.issue.id === context.issue.id || node.type === 'issue.save' && node.match === 'issue')) context.issue = result.issue;
        mark(node.id, { output: clip(output.slice(-2000), 2000), ...(result.exit !== undefined && { exit: result.exit }), error: null });
        return 'out';
      } catch (error) {
        await log.close();
        if (phase.halted) return null;
        lastError = error?.message ?? String(error); lastOutput = error?.output ?? '';
        if (node.name) context.nodes[node.name] = { status: 'failed', exit: error?.exit ?? null, output: String(lastOutput).slice(-OUTPUT_KEEP), answer: '' };
        mark(node.id, { error: clip(lastError, 300), ...(error?.exit !== undefined && { exit: error.exit }) });
        await write(`  실패: ${clip(lastError, 300)}`);
      }
    }
    fail(phase, node, lastError, lastOutput);
    return null;
  }

  // A loop node: the first visit starts it, each visit back from its body is the next turn. Its turn is ${loop.item} / ${loop.index}.
  async function loopTurn(phase, node) {
    let held = loops.get(node.id);
    if (!held) {
      held = { index: -1, outer: context.loop, items: null, total: Infinity };
      if (node.mode === 'each') { held.items = loopItems(substitute(node.list, context)); held.total = held.items.length; }
      if (node.mode === 'count') { const count = Number(substitute(node.count, context).trim()); held.total = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0; }
      loops.set(node.id, held);
      await write(`  ${node.mode === 'while' ? '조건이 참인 동안' : `${held.total}번`} 반복합니다.`);
    }
    held.index += 1;
    const end = async why => { loops.delete(node.id); context.loop = held.outer; if (why) await write(`  ${why}`); mark(node.id, { turn: held.index }); return 'done'; };
    if (held.index >= node.max) return end(`최대 ${node.max}번을 채워 반복을 마칩니다.`);
    if (held.index >= held.total) return end('');
    if (node.mode === 'while' && !await evaluate(node.condition, look())) return end('조건이 거짓이라 반복을 마칩니다.');
    context.loop = { item: held.items ? held.items[held.index] : held.index + 1, index: held.index, count: held.total === Infinity ? '' : held.total };
    mark(node.id, { turn: held.index + 1 });
    return 'body';
  }

  // A question for a person: the run waits here (the home's 답 기다림) until they pick an option, write an answer, the time runs out, or a stop.
  async function askPerson(phase, node) {
    const text = substitute(node.text, context), key = `${run.id}\0${node.id}`, until = node.timeoutSec ? now() + node.timeoutSec * 1000 : 0;
    asks.get(key)?.({ stopped: true }); // a loop that comes back while the first still waits
    const reply = await new Promise(resolve => {
      let timer = null;
      const answer = value => { if (timer) clearTimer(timer); phase.cancels.delete(cancel); if (asks.get(key) === answer) asks.delete(key); resolve(value); };
      const cancel = () => answer({ stopped: true });
      phase.cancels.add(cancel); asks.set(key, answer);
      if (until) { timer = setTimer(() => answer({ timeout: true }), node.timeoutSec * 1000); timer.unref?.(); }
      mark(node.id, { waiting: { text, options: node.options, input: node.input, until, at: now() } });
      host.notify({ title: `${workflow.name}: 답이 필요합니다`, body: text, workflowId: workflow.id, runId: run.id, status: 'attention', phone: node.phone });
    });
    mark(node.id, { waiting: null });
    if (reply.stopped) return null;
    if (reply.timeout) { await write('  시간 안에 답이 없었습니다.'); mark(node.id, { answer: { timeout: true, at: now() } }); return 'timeout'; }
    const option = node.options.find(item => item.id === reply.option);
    const said = option ? option.label : String(reply.text ?? '');
    if (node.name) context.nodes[node.name] = { status: 'done', exit: null, output: said, answer: said };
    mark(node.id, { answer: { ...(option ? { option: option.id, label: option.label } : { text: clip(said, 2000) }), at: now() } });
    await write(`  답: ${clip(said, 200)}`);
    return option ? option.id : 'text';
  }

  // A node; returns the handle to leave by, or null to end this path here.
  async function act(phase, node) {
    if (WORKING.includes(node.type)) return work(phase, node);
    switch (node.type) {
      case 'start': case 'failure': case 'join': return 'out';
      case 'notify': host.notify({ title: substitute(node.title, context).trim() || workflow.name, body: substitute(node.text, context), workflowId: workflow.id, runId: run.id, status: 'workflow', phone: node.phone }); return 'out';
      case 'set': {
        const shown = [];
        for (const item of node.assign) {
          const value = substitute(item.value, context);
          if (item.var.startsWith('state.')) { const key = item.var.slice(6); context.state[key] = await keep(key, old => applyOp(item.op, old, value)); shown.push(`${item.var}=${clip(context.state[key], 200)}`); }
          else { context.vars[item.var] = applyOp(item.op, context.vars[item.var] ?? '', value); shown.push(`${item.var}=${clip(context.vars[item.var], 200)}`); }
        }
        await write(`  ${shown.join(', ')}`);
        return 'out';
      }
      case 'finish': {
        const message = substitute(node.message, context).trim();
        phase.finished = { status: node.status === 'failure' ? 'failed' : 'done', message };
        if (message) await write(`  ${message}`);
        halt(phase, phase.finished.status);
        if (node.status === 'failure') phase.error ??= message || `"${nodeLabel(node)}"에서 실패로 끝냈습니다.`;
        return null;
      }
      case 'branch': {
        for (const branch of node.branches) if (await evaluate(branch.condition, look())) { await write(`  갈래: ${branch.label}`); return branch.id; }
        await write('  갈래: 그 밖'); return 'else';
      }
      case 'loop': return loopTurn(phase, node);
      case 'ask': return askPerson(phase, node);
      case 'wait': {
        if (node.mode === 'delay') return await sleep(phase, node.delaySec * 1000) ? 'out' : null;
        if (node.mode === 'until') {
          const [hour, minute] = node.at.split(':').map(Number), at = nextRun(`${minute} ${hour} * * *`, now(), zone);
          await write(`  ${new Date(at).toLocaleString('ko-KR')}까지 기다립니다.`);
          return await sleep(phase, Math.max(0, at - now())) ? 'out' : null;
        }
        const limit = node.timeoutSec ? now() + node.timeoutSec * 1000 : Infinity;
        for (;;) {
          if (await evaluate(node.condition, look())) return 'out';
          if (now() + node.intervalSec * 1000 > limit) {
            await write('  조건을 기다리다 제한 시간이 지났습니다.');
            if (out(node.id, 'timeout').length) return 'timeout';
            fail(phase, node, `조건을 ${node.timeoutSec}초 동안 기다렸지만 맞지 않았습니다.`); return null;
          }
          if (!await sleep(phase, node.intervalSec * 1000)) return null;
        }
      }
      default: return null;
    }
  }

  // A phase runs from its entry nodes until no path is left; joins that wait for paths that will never come go on with what came.
  function runPhase(...entries) {
    return new Promise(resolve => {
      const phase = { pending: 0, failedId: null, halted: false, cancels: new Set(), joins: new Map(), result: null, error: null, failure: null, finished: null };
      current = phase;
      const done = () => {
        if (--phase.pending > 0) return;
        const waiting = !phase.halted && [...phase.joins.entries()].find(([, join]) => join.arrived.size && !join.fired);
        if (waiting) { const [id] = waiting; phase.joins.delete(id); phase.pending++; void pass(byId.get(id), 'out').catch(() => {}).finally(done); return; }
        resolve(phase);
      };
      const go = (id, via) => {
        phase.pending++;
        void visit(id, via).catch(error => { fail(phase, byId.get(id), error?.message ?? String(error)); }).finally(done);
      };
      const leave = async (node, handle) => {
        for (const edge of out(node.id, handle)) {
          if (edge.max) { const count = taken.get(edge.id) ?? 0; if (count >= edge.max) { await write(`  "${nodeLabel(node)}"에서 되돌아가는 연결을 ${edge.max}번 써서 더 가지 않습니다.`); continue; } taken.set(edge.id, count + 1); }
          go(edge.to, edge.id);
        }
      };
      async function visit(id, via) {
        if (phase.halted) return;
        const node = byId.get(id);
        if (node.type === 'join') {
          const join = phase.joins.get(id) ?? { arrived: new Set(), fired: false }, total = incoming(id).length;
          phase.joins.set(id, join);
          join.arrived.add(via);
          if (node.mode === 'any') {
            const first = !join.fired; join.fired = true;
            if (join.arrived.size >= total) phase.joins.delete(id);
            if (!first) return;
          } else if (join.arrived.size < total) return;
          else phase.joins.delete(id);
        }
        await pass(node);
      }
      // Runs a node and follows the edges out of the handle it chose (`handle` given: a join released without running anything).
      async function pass(node, handle) {
        const started = now();
        mark(node.id, { status: 'running', startedAt: started, endedAt: null, count: (nodes[node.id]?.count ?? 0) + 1 });
        await write(`[${new Date(started).toLocaleTimeString('ko-KR')}] ${TYPE_WORD[node.type] ?? node.type}${nodeLabel(node) === TYPE_WORD[node.type] ? '' : ` ${nodeLabel(node)}`}`);
        const next = handle ?? await act(phase, node);
        const status = phase.failedId === node.id ? 'failed' : next === null && phase.halted && node.type !== 'finish' ? 'stopped' : 'done';
        mark(node.id, { status, endedAt: now() });
        if (next !== null && !phase.halted) await leave(node, next);
      }
      for (const entry of entries) go(entry.id, null);
    });
  }

  return {
    stop(why) { stopWhy = why; if (current) halt(current, 'stopped'); },
    async run() {
      const entry = type => workflow.nodes.find(node => node.type === type);
      let timer = null;
      context.state = { ...await store.stateOf(workflow.id) };
      if (workflow.settings.timeoutSec) { timer = setTimer(() => { timedOut = true; if (current) halt(current, 'timeout'); }, workflow.settings.timeoutSec * 1000); timer.unref?.(); }
      if (resume) {
        Object.assign(nodes, resume.nodes);
        Object.assign(context.vars, resume.vars);
        Object.assign(context.nodes, resume.values ?? {});
        await write(`앱이 다시 시작되어 ${resume.from.map(id => `"${nodeLabel(byId.get(id))}"`).join(', ')}부터 이어서 합니다.`);
      }
      const main = await runPhase(...(resume ? resume.from.map(id => byId.get(id)) : [entry('start')]));
      let status = stopWhy ? 'stopped' : timedOut ? 'timeout' : main.result ?? 'done', error = main.error ?? (timedOut ? `전체 제한 시간 ${workflow.settings.timeoutSec}초가 지났습니다.` : null);
      const failure = main.failure ?? (timedOut ? { node: '', type: 'timeout', error: error ?? '', output: '', at: String(now()) } : null);
      let recovered = false;
      // An error (not a finish that says failure, not a stop) goes on from the failure node.
      if (failure && !stopWhy && !main.finished && entry('failure')) {
        context.failure = failure; timedOut = false;
        mark(entry('failure').id, { failure });
        await write(`실패 노드로 갑니다: ${failure.node ? `"${failure.node}" ` : ''}${clip(failure.error, 200)}`);
        const after = await runPhase(entry('failure'));
        if (stopWhy) status = 'stopped';
        else if (after.finished?.status === 'done') { status = 'done'; recovered = true; }
        else if (after.failure) { status = 'failed'; error = `실패 처리 중 ${after.error}`; }
      }
      if (timer) clearTimer(timer);
      if (saving) { clearTimer(saving); saving = null; }
      const finished = main.finished ?? null;
      return { status, ...(error && !recovered && { error }), ...(failure && { failure }), ...(finished?.message && { message: finished.message }), nodes, vars: context.vars, values: context.nodes };
    }
  };
}

// The node a person answers (sched/ask/answer): checks the answer against what the node offers.
export function checkAnswer(node, { option, text }) {
  if (option !== undefined && option !== null && option !== '') {
    if (!node.options.some(item => item.id === option)) throw fault('INVALID_INPUT', '그 선택지는 없습니다.');
    return { option };
  }
  if (!node.input) throw fault('INVALID_INPUT', '선택지를 고르세요.');
  const said = String(text ?? '').trim();
  if (!said || said.length > 4000) throw fault('INVALID_INPUT', '답을 4000자까지 쓰세요.');
  return { text: said };
}
