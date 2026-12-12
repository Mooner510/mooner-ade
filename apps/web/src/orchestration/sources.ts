// Whose words a card, a report or a note of the orchestration screen shows, so its pictures and file chips are read in that chat (ChatSurface.tsx).
// A runner's are its own chat's in its project; the orchestrator's are its chat's in ADE's home project, the project its conversation runs in
// (OrchestrationView provides it, so a card deep in the board need not be handed it).
import { createContext, useContext } from 'react';
import type { ChatSource } from '../ChatSurface';
import type { Board, Orchestrator, ReportBy } from './store';

export const HomeProject = createContext('');

// The orchestrator's own words.
export function useOrchSource(orch: Pick<Orchestrator, 'chatId'>): ChatSource {
  return { projectId: useContext(HomeProject), chatId: orch.chatId };
}

// The runner's chat when it is known on the board, else the orchestrator's.
export function runnerSource(board: Pick<Board, 'runners'>, runnerId: string | undefined, home: ChatSource): ChatSource {
  const runner = runnerId ? board.runners.find(item => item.id === runnerId) : undefined;
  return runner ? { projectId: runner.projectId, chatId: runner.chatId } : home;
}

// Who wrote a report: the runner that published it, else the orchestrator.
export const reportSource = (board: Pick<Board, 'runners'>, by: ReportBy, home: ChatSource): ChatSource => runnerSource(board, by.kind === 'runner' ? by.id : undefined, home);
