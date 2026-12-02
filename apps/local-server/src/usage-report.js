const count = value => Math.round(value).toLocaleString('ko-KR');
const pct = ratio => `${(ratio * 100).toFixed(1)}%`;
const quotaPct = value => `${Number(value.toFixed(2))}%`;
const providerName = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor' };
const timestamp = (at, timeZone) => new Date(at).toLocaleString('ko-KR', {
  timeZone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

// Show the most-used limit from each account's latest reading. An older window can
// disappear on a plan change, so never fill it in from a previous snapshot.
function quotaFinding(summary, now) {
  if (summary.projectFilter || summary.authFilter) return null;
  const latest = new Map();
  for (const shot of summary.snapshots || []) {
    if (shot.at > now || now - shot.at > 3_600_000) continue;
    const key = JSON.stringify([shot.provider, shot.accountKey]);
    if (!latest.has(key) || latest.get(key).at < shot.at) latest.set(key, shot);
  }
  let highest;
  for (const shot of latest.values()) for (const window of shot.windows || []) {
    if (!(window.resetsAt > now) || !Number.isFinite(window.percent) || window.percent < 0 || window.percent > 100) continue;
    if (!highest || window.percent > highest.window.percent || (window.percent === highest.window.percent && shot.at > highest.shot.at)) highest = { shot, window };
  }
  if (!highest) return null;
  const { shot, window } = highest;
  const account = summary.accounts?.find(row => row.key === shot.accountKey)?.label;
  const subject = [account || providerName[shot.provider], window.label || window.key].filter(Boolean).join(' · ');
  const daysLeft = (window.resetsAt - shot.at) / 86_400_000;
  const dailyBudget = daysLeft >= 1 && window.percent < 100
    ? ` 초기화까지 고르게 쓰려면 하루 평균 약 ${Number(((100 - window.percent) / daysLeft).toFixed(1))}%p씩 쓸 수 있어요.` : '';
  return {
    id: 'quota', tone: window.percent >= 90 ? 'improve' : 'info', title: '사용률이 가장 높은 한도',
    metric: `${quotaPct(100 - window.percent)} 남음`, context: subject,
    text: `${timestamp(shot.at, summary.timeZone)} 기준으로 한도의 ${quotaPct(window.percent)}를 사용했어요. ${timestamp(window.resetsAt, summary.timeZone)}에 초기화돼요.` + dailyBudget
  };
}

export function buildReport(summary, now = Date.now()) {
  const findings = [];
  const { tokens, inputFamily, cacheHitRate, writeHeavy } = summary;
  if (inputFamily > 0 && Number.isFinite(cacheHitRate)) {
    const parts = [
      { label: '캐시 읽기', tokens: tokens.cacheRead },
      { label: '캐시 쓰기', tokens: tokens.cacheCreate },
      { label: '일반 입력', tokens: tokens.input }
    ];
    findings.push({
      id: 'cache', tone: 'info', title: '입력 토큰 재사용률', metric: pct(cacheHitRate),
      text: `입력 ${count(inputFamily)}토큰 중 ${count(tokens.cacheRead)}토큰을 캐시에서 읽었어요.` +
        (cacheHitRate <= 0.2 ? ' 새 대화가 많았거나 매번 다른 자료를 입력했는지 살펴보세요.' : ''),
      parts
    });
  }
  if (writeHeavy && tokens.cacheCreate > 0) {
    findings.push({
      id: 'cache-write', tone: writeHeavy.count ? 'improve' : 'info', title: '캐시 쓰기가 집중된 턴', metric: `${count(writeHeavy.count)}턴`,
      text: writeHeavy.count ? '캐시에 1만 토큰 이상 쓰고, 쓰기가 해당 턴 입력의 절반 이상인 기록이에요. 새 대화를 시작했거나 긴 자료를 다시 넣은 턴인지 확인해 보세요.'
        : '캐시에 1만 토큰 이상 쓰면서 쓰기가 해당 턴 입력의 절반 이상을 차지한 턴은 없어요.',
      examples: writeHeavy.examples
    });
  }
  const quota = quotaFinding(summary, now);
  if (quota) findings.push(quota);
  if (summary.compactions >= 3 && summary.compactions / summary.turns >= 0.2) {
    findings.push({ id: 'compact', tone: 'info', title: '컨텍스트 압축', metric: `${count(summary.compactions)}회`,
      text: `${count(summary.turns)}턴 동안 이전 대화 내용이 요약됐어요. 새 작업을 시작할 때 필요한 결정 사항만 새 대화로 옮겨 보세요.` });
  }
  return { sections: [{ id: 'evaluation', title: '사용 평가', paragraphs: findings }], suggestions: findings };
}

export function buildSessionReport({ tokens, turns, compactions, cacheHitRate }) {
  return buildReport({
    turns, compactions, cacheHitRate, tokens: { input: tokens.input, cacheRead: tokens.read, cacheCreate: tokens.write5m + tokens.write1h },
    inputFamily: tokens.input + tokens.read + tokens.write5m + tokens.write1h
  });
}
