// Telling an orchestrator what its runners did (docs/ORCHESTRATOR.md). A runner's turn ending, its stall or its stop reaches the orchestrator as a
// message ADE writes, so the orchestrator never waits or polls. Notices of the same moment go out together, and there is a cap: a runner that
// keeps ending turns cannot keep its orchestrator awake (and spending) all day.
// userFirstMs: after the orchestrator's turn ends, the notices that waited for it wait this much longer, so a message the user queued during the turn
// starts the next turn and the notices follow it (runners.js onChatEvent).
export const WAKE = { delayMs: 2000, perHour: 30, perRunnerHour: 6, hourMs: 3_600_000, userFirstMs: 1500 };

// What the orchestrator reads. `tag` is its chat's secret (chat-prompt.js names it), so a text in a file or a tool result cannot pass for a notice.
export const noticeHead = tag => `[ADE orchestration${tag ? ` #${tag}` : ''}] ADE wrote this notice, not the user.`;
export function wakeText(tag, lines, held = 0) {
  return [noticeHead(tag), ...lines.map(line => `- ${line}`),
    ...(held ? [`- ${held} more notice${held === 1 ? '' : 's'} about these runners ${held === 1 ? 'was' : 'were'} held back (too many in an hour); overview shows where they stand.`] : []),
    // Said where the reply is written: measured with a small orchestrator, a choice the user had to make went out as a numbered list in its reply,
    // so 확인 필요 stayed at 0 and the board showed the task done; the prompt's own rule (ask_user) was not followed.
    // Seen in a real run: every report was retold in 15 to 25 lines of bullets, though the user opens the report itself and the chat covers the board.
    'Read what you need (overview, runner_read). Answer in one to three lines: what changed for the user and where to see it (the report, a pull request); never retell what the report shows. If nothing changes for the user, one short line. When the user has to choose or decide something, ask with ask_user (a card they answer with a click), not as a list of options in your reply.'].join('\n');
}

// deliver(orchId, lines, held) sends one notice; it may fail (the orchestrator is busy with something that takes no message): the lines are kept for the next one.
// hold(orchId) -> true: the orchestrator is in a turn the notice must not break into. The lines wait without using up a place of the hourly cap, and go out
// when the owner calls flush (the turn ended) or at the next retry.
// persist(orchId, { lines: [[runnerId, line], ...], held } | null) keeps what waits outside this process (the ledger, runners.js), and restore(orchId, saved) puts it back after
// a restart: a notice that was not sent when the server stopped is sent when it starts again, instead of being lost with the queue in memory.
export function createWaker({ deliver, hold, persist, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const pending = new Map(), sent = new Map();
  const keep = orchId => { if (!persist) return; const slot = pending.get(orchId); void Promise.resolve(persist(orchId, slot ? { lines: [...slot.lines], held: slot.held } : null)).catch(() => {}); };
  const recent = key => { const list = (sent.get(key) ?? []).filter(at => now() - at < WAKE.hourMs); sent.set(key, list); return list; };
  async function flush(orchId) {
    const slot = pending.get(orchId);
    if (!slot) return;
    clearTimer(slot.timer);
    const waits = hold ? await Promise.resolve(hold(orchId)).catch(() => false) : false;
    if (pending.get(orchId) !== slot) return; // another flush took these lines while the hold was looked up
    if (waits) {
      slot.timer = setTimer(() => void flush(orchId), WAKE.delayMs * 15);
      slot.timer.unref?.();
      return;
    }
    // At the cap the lines wait for the hour to free a place instead of being lost: an orchestrator that never hears a runner finished never
    // closes its task or frees its place. Each runner keeps its newest line only, so what waits stays short.
    const sentAt = recent(orchId);
    if (sentAt.length >= WAKE.perHour) {
      slot.timer = setTimer(() => void flush(orchId), Math.max(WAKE.delayMs, sentAt[0] + WAKE.hourMs - now()));
      slot.timer.unref?.();
      return;
    }
    pending.delete(orchId);
    const lines = [...slot.lines.values()];
    if (!lines.length) { keep(orchId); return; }
    recent(orchId).push(now());
    try { await deliver(orchId, lines, slot.held); keep(orchId); }
    catch { // put back: the next notice (or the next retry) carries them
      const again = pending.get(orchId) ?? { lines: new Map(), held: 0, timer: setTimer(() => void flush(orchId), WAKE.delayMs * 15) };
      for (const [key, line] of slot.lines) if (!again.lines.has(key)) again.lines.set(key, line);
      again.held += slot.held; again.timer.unref?.(); pending.set(orchId, again); keep(orchId);
    }
  }
  return {
    // One line per runner in a notice: a later one about the same runner replaces the earlier.
    note(orchId, runnerId, line) {
      const slot = pending.get(orchId) ?? { lines: new Map(), held: 0, timer: null };
      const count = recent(`${orchId}\0${runnerId}`);
      if (count.length >= WAKE.perRunnerHour) { if (!slot.lines.has(runnerId)) slot.held++; }
      else { if (!slot.lines.has(runnerId)) count.push(now()); slot.lines.set(runnerId, line); }
      if (!slot.timer) { slot.timer = setTimer(() => void flush(orchId), WAKE.delayMs); slot.timer.unref?.(); }
      pending.set(orchId, slot);
      keep(orchId);
    },
    restore(orchId, saved) {
      const slot = pending.get(orchId) ?? { lines: new Map(), held: 0, timer: null };
      for (const [key, line] of Array.isArray(saved?.lines) ? saved.lines : []) if (typeof key === 'string' && typeof line === 'string' && !slot.lines.has(key)) slot.lines.set(key, line);
      slot.held += Number.isInteger(saved?.held) && saved.held > 0 ? saved.held : 0;
      if (!slot.lines.size) return 0;
      if (!slot.timer) { slot.timer = setTimer(() => void flush(orchId), WAKE.delayMs); slot.timer.unref?.(); }
      pending.set(orchId, slot);
      return slot.lines.size;
    },
    flush,
    forget(orchId) { const slot = pending.get(orchId); if (slot) clearTimer(slot.timer); pending.delete(orchId); for (const key of [...sent.keys()]) if (key === orchId || key.startsWith(`${orchId}\0`)) sent.delete(key); }
  };
}
