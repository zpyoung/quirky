import type { AgentStatusIpcPayload } from '../../shared/agent-status-ipc-payload'
import { isPathInsideOrEqual } from '../../shared/cross-platform-path'
import { resolveRealPathSync } from '../../shared/real-path-sync'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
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

/** The loop could not end its agent's last turn, so the agent may still write, whatever it reports. */
function mayStillWork({ state, pauseReason, pauseDetail }: StoredLoop): boolean {
  return state === 'paused' && pauseReason === 'cap-time' && pauseDetail === 'turn-did-not-stop'
}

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
  workspaceRoot(workspaceId: string): string | null
}): LoopWorkspaceWriters {
  const rootOf = (id: string): string | null => {
    const root = deps.workspaceRoot(id)
    return root === null ? null : (resolveRealPathSync(root) ?? root)
  }
  // git keeps worktrees apart even when one lies inside another; a folder workspace is any folder
  const sharesFiles = (loop: StoredLoop, workspaceId: string | undefined): boolean => {
    if (workspaceId === loop.worktreeId) {
      return true
    }
    if (workspaceId === undefined) {
      return false
    }
    if (loop.workspaceKind === 'git' && parseWorkspaceKey(workspaceId)?.type !== 'folder') {
      return false
    }
    const [ours, theirs] = [rootOf(loop.worktreeId), rootOf(workspaceId)]
    return (
      ours !== null &&
      theirs !== null &&
      (isPathInsideOrEqual(ours, theirs) || isPathInsideOrEqual(theirs, ours))
    )
  }
  const isWorking = (row: AgentStatusRow): boolean =>
    row.state === 'working' || row.state === 'blocked'
  const agentsIn = (loop: StoredLoop): AgentStatusRow[] =>
    deps
      .agentStatus()
      .filter((row) => sharesFiles(loop, row.worktreeId) && row.providerSessionOnly !== true)
  const nameOf = (row: AgentStatusRow): string => `${row.agentType ?? 'an agent'} (${row.paneKey})`
  const otherLoops = (loop: StoredLoop, since: number): string[] =>
    deps.store
      .listLoops()
      .filter(({ id, worktreeId }) => id !== loop.id && sharesFiles(loop, worktreeId))
      .filter((other) => {
        const last = deps.store.listIterations(other.id, { limit: 1 }).at(-1)
        const isRecent = last !== undefined && (last.endedAt === null || last.endedAt >= since)
        return isRecent || mayStillWork(other)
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
      ...(mayStillWork(loop)
        ? ['the agent of this loop, whose last turn did not end; resume or stop the loop first']
        : []),
      ...otherLoops(loop, Number.POSITIVE_INFINITY)
    ],
    editorSavesSince: (folder, from) =>
      editorSavesKnownSince(from)
        ? editorSavesUnder(folder, from, Date.now()).map(({ name }) => name)
        : null
  }
}
