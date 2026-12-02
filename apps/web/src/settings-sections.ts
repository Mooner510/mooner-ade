// The settings window's sections, kept out of Settings.tsx so the app shell can list them (command palette, shortcut guide) without loading the window (split off).
import type { IconName } from './Icon';

export type Section = 'appearance' | 'terminal' | 'ai' | 'chat' | 'orchestration' | 'status' | 'git' | 'wakatime' | 'plugins' | 'feedback' | 'keys' | 'about';
export const sections: { id: Section; label: string; icon: IconName }[] = [
  { id: 'appearance', label: '외관', icon: 'panelLeft' },
  { id: 'terminal', label: '터미널', icon: 'terminal' },
  { id: 'ai', label: 'AI 툴', icon: 'claude' },
  { id: 'chat', label: '채팅', icon: 'chat' },
  { id: 'orchestration', label: '오케스트레이션', icon: 'hub' },
  { id: 'status', label: '상태바', icon: 'statusBar' },
  { id: 'git', label: 'Git', icon: 'graph' },
  { id: 'wakatime', label: 'WakaTime', icon: 'clock' },
  { id: 'plugins', label: '플러그인', icon: 'plugin' },
  { id: 'feedback', label: '피드백', icon: 'feedback' },
  { id: 'keys', label: '단축키', icon: 'code' },
  { id: 'about', label: '정보', icon: 'info' }
];
// The phone app has no use for these: shortcuts, the terminal and status bar tuning, WakaTime, Git's log and diff settings.
export const PHONE_HIDDEN: readonly Section[] = ['keys', 'terminal', 'status', 'wakatime', 'git'];
// The orchestration mode is this PC's own for now: a window that reaches the PC from elsewhere (the phone app included) does not show it.
export const REMOTE_HIDDEN: readonly Section[] = ['orchestration'];
export const visibleSections = (phone: boolean, remote = phone) => phone || remote ? sections.filter(item => !(phone && PHONE_HIDDEN.includes(item.id)) && !(remote && REMOTE_HIDDEN.includes(item.id))) : sections;
// The command palette's `,` search opens these (palette entries in main.tsx); on the phone app only the ones it shows.
export const settingsSections: readonly { id: Section; label: string; icon: IconName }[] = sections;
