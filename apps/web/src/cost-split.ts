import { cacheReadShare } from './cache-read-share.ts';

// The CLI reports one session total. This divides it among the four token kinds by the usual price ratios (output 5x input, cache write 1.25x, cache read per model),
// so the parts always add up to the reported total. They are an estimate, not billed amounts.
// ponytail: a 1-hour cache write really costs 2x; live state does not tell 5m from 1h, so it counts as 1.25x. Split it in usageOf (chat-claude.js) if that matters.
export type CostKind = 'input' | 'output' | 'cacheRead' | 'cacheCreate';
export const costKinds: [CostKind, string][] = [['input', '입력'], ['output', '출력'], ['cacheRead', '캐시 읽기'], ['cacheCreate', '캐시 쓰기']];

export function costSplit(tokens: Record<CostKind, number> | null | undefined, costUsd: number | null, model: string | null | undefined): Record<CostKind, number> | null {
  if (!tokens || costUsd === null || !(costUsd > 0)) return null;
  const ratio: Record<CostKind, number> = { input: 1, output: 5, cacheRead: cacheReadShare(model ?? ''), cacheCreate: 1.25 };
  const weight = costKinds.map(([kind]) => ({ kind, value: (tokens[kind] || 0) * ratio[kind] }));
  const sum = weight.reduce((a, item) => a + item.value, 0);
  if (!(sum > 0)) return null;
  return Object.fromEntries(weight.map(item => [item.kind, costUsd * item.value / sum])) as Record<CostKind, number>;
}

// Tooltip / table text for one kind: "$0.1234 (31%)".
export const costPart = (usd: number, total: number, money: (value: number) => string) => { const percent = usd / total * 100; return `$${money(usd)} (${percent < 1 ? '<1' : Math.round(percent)}%)`; };
