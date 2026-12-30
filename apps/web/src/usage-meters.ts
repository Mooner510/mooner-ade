// Status-bar usage chips, one list per provider. A chip appears only when that account's reading includes it and the user left it on.
export type UsageProvider = 'claude' | 'codex' | 'grok';
export type UsageStyle = 'bar' | 'text';

export const usageMeterCatalog: Record<UsageProvider, { id: string; label: string }[]> = {
  claude: [
    { id: 'session', label: '5시간' }, { id: 'weekly', label: '주간' }, { id: 'fable', label: 'Fable' },
    { id: 'credit', label: '크레딧' }
  ],
  codex: [{ id: 'session', label: '5시간' }, { id: 'weekly', label: '주간' }, { id: 'credit', label: '크레딧' }],
  // `grok usage` reports the plan's limit for one period.
  grok: [{ id: 'weekly', label: '주간' }, { id: 'daily', label: '일간' }, { id: 'monthly', label: '월간' }, { id: 'period', label: '한도' }]
};

export const defaultUsageMeters: Record<UsageProvider, string[]> = {
  claude: ['session', 'weekly', 'fable', 'credit'],
  codex: ['session', 'weekly', 'credit'],
  grok: ['weekly', 'daily', 'monthly', 'period']
};

export const usageMetersOf = (provider: UsageProvider, shown?: Partial<Record<UsageProvider, string[]>>) => {
  const known = new Set(usageMeterCatalog[provider].map(item => item.id));
  return (shown?.[provider] ?? defaultUsageMeters[provider]).filter(id => known.has(id));
};

// `showSession` is the Claude 5-hour switch (plans without that window hide it even when the chip is enabled).
export const barWindows = <T extends { key: string }>(windows: T[], meters: string[], showSession: boolean) =>
  windows.filter(item => meters.includes(item.key) && (item.key !== 'session' || showSession));

// Meters the user left on that the reading does not include (the account has no such window), for the detail popover: otherwise the chip just never appears.
export const missingMeters = (provider: UsageProvider, windows: { key: string }[], meters: string[]) =>
  usageMeterCatalog[provider].filter(item => item.id !== 'credit' && meters.includes(item.id) && !windows.some(window => window.key === item.id)).map(item => item.label);

// Per-model weekly windows (Claude's Fable): they have their own chip, row and color, and never speak for the account's overall limit.
const modelScoped = new Set(['fable']);

// The windows the phone's status strip lists: what the user left on, without the model-scoped ones (the sheet a tap opens has those).
export const stripWindows = <T extends { key: string }>(windows: T[], meters: string[], showSession: boolean) =>
  barWindows(windows, meters, showSession).filter(item => !modelScoped.has(item.key));

// The single number that speaks for a provider (bar tint, another account's chip on the phone status strip): its highest account-wide reading. Model-scoped windows and the hidden 5-hour window are left out; credit percents count as readings. An account that only reports a model window shows that one rather than nothing.
export const headlinePercent = (windows: { key: string; percent: number }[], sessionOn: boolean, credits: (number | null | undefined)[] = []): number | null => {
  const shown = windows.filter(item => item.key !== 'session' || sessionOn), overall = shown.filter(item => !modelScoped.has(item.key));
  const values = [...(overall.length ? overall : shown).map(item => item.percent), ...credits.map(value => value ?? -1)].filter(value => value >= 0);
  return values.length ? Math.max(...values) : null;
};
