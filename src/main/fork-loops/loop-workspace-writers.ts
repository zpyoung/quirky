import type { AgentStatusIpcPayload } from '../../shared/agent-status-ipc-payload'
import {
  editorSavesKnownSince,
  editorSavesUnder
} from '../native-chat/turn-review/unsaved-text/editor-save-record'
import type { StoredLoop } from './loop-database'
import type { LoopStore } from './loop-store'

type AgentStatusRow = Pick<
  AgentStatusIpcPayload,
  | 'paneKey'
  | 'worktreeId'
  | 'state'
  | 'agentType'
  | 'receivedAt'
  | 'evidenceObservedAt'
  | 'providerSessionOnly'
  | 'restoredUnconfirmed'
>

/** Who else has a hand in a loop's workspace. It can only name writers this host can see. */
export type LoopWorkspaceWriters = {
  /** Anyone but the loop's own agent panes who was at work since `since`. */
  othersSince(loop: StoredLoop, ownPanes: ReadonlySet<string>, since: number): string[]
  /** Anyone at work right now, the loop's own agent included. */
  workingNow(loop: StoredLoop): string[]
  /** Files under `folder` saved from a Quirky editor since `from`; null when not all are known. */
  editorSavesSince(folder: string, from: number): string[] | null
}

export function createLoopWorkspaceWriters(deps: {
  store: Pick<LoopStore, 'listLoops' | 'listIterations'>
  agentStatus: () => readonly AgentStatusRow[]
}): LoopWorkspaceWriters {
  const isWorking = (row: AgentStatusRow): boolean =>
    row.state === 'working' || row.state === 'blocked'
  const agentsIn = (loop: StoredLoop): AgentStatusRow[] =>
    deps
      .agentStatus()
      .filter((row) => row.worktreeId === loop.worktreeId && row.providerSessionOnly !== true)
  const nameOf = (row: AgentStatusRow): string => `${row.agentType ?? 'an agent'} (${row.paneKey})`
  const otherLoops = (loop: StoredLoop, since: number): string[] =>
    deps.store
      .listLoops({ worktreeId: loop.worktreeId })
      .filter(({ id }) => id !== loop.id)
      .filter(({ id }) => {
        const last = deps.store.listIterations(id, { limit: 1 }).at(-1)
        return last !== undefined && (last.endedAt === null || last.endedAt >= since)
      })
      .map(({ name }) => `loop ${name}`)
  return {
    othersSince: (loop, ownPanes, since) => [
      ...agentsIn(loop)
        .filter((row) => !ownPanes.has(row.paneKey))
        .filter((row) => isWorking(row) || (row.evidenceObservedAt ?? row.receivedAt) >= since)
        .map(nameOf),
      ...otherLoops(loop, since)
    ],
    workingNow: (loop) => [
      ...agentsIn(loop)
        .filter((row) => isWorking(row) && !row.restoredUnconfirmed)
        .map(nameOf),
      ...otherLoops(loop, Number.POSITIVE_INFINITY)
    ],
    editorSavesSince: (folder, from) =>
      editorSavesKnownSince(from)
        ? editorSavesUnder(folder, from, Date.now()).map(({ name }) => name)
        : null
  }
}
