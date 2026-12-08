import { realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { TurnChangesFile } from '../../../shared/agent-session-journal-v1-items'
import type { StructuredAgentSessionLogger } from './structured-agent-session-logger'

export type TurnObserverUnattributedReason =
  | 'snapshot-failed'
  | 'shell-writes-in-folder'
  | 'no-start-snapshot'
  | 'evicted'

export type TurnObserverListener = {
  turnStarted(sessionId: string, turnId: string, directory: string): void
  turnAttributed(
    sessionId: string,
    turnId: string,
    directory: string,
    files: TurnChangesFile[],
    editedOutside: string[]
  ): void
  turnUnattributed(
    sessionId: string,
    turnId: string,
    directory: string,
    reason: TurnObserverUnattributedReason
  ): void
}

function isInsideRoot(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

export async function resolveTurnWorkspaceRoots(directory: string): Promise<string[]> {
  return [directory, await realpath(directory).catch(() => directory)]
}

export async function extractEditedOutside(
  editedPaths: readonly string[],
  directory: string,
  roots: readonly string[]
): Promise<string[]> {
  if (editedPaths.length === 0) {
    return []
  }
  const seen = new Set<string>()
  const outside: string[] = []
  for (const raw of editedPaths) {
    const resolved = resolve(directory, raw)
    if (roots.some((root) => isInsideRoot(root, resolved))) {
      continue
    }
    const realTarget = await realpath(resolved).catch(() => null)
    if (realTarget !== null && roots.some((root) => isInsideRoot(root, realTarget))) {
      continue
    }
    if (!seen.has(resolved)) {
      seen.add(resolved)
      outside.push(resolved)
    }
  }
  return outside
}

const hostTurnObserverListeners = new Set<TurnObserverListener>()

const hostTurnObserverListenerProxy: TurnObserverListener = {
  turnStarted(sessionId, turnId, directory) {
    for (const listener of hostTurnObserverListeners) {
      try {
        listener.turnStarted(sessionId, turnId, directory)
      } catch {
        // Listener errors must never break other observers or journal processing.
      }
    }
  },
  turnAttributed(sessionId, turnId, directory, files, editedOutside) {
    for (const listener of hostTurnObserverListeners) {
      try {
        listener.turnAttributed(sessionId, turnId, directory, files, editedOutside)
      } catch {
        // Listener errors must never break other observers or journal processing.
      }
    }
  },
  turnUnattributed(sessionId, turnId, directory, reason) {
    for (const listener of hostTurnObserverListeners) {
      try {
        listener.turnUnattributed(sessionId, turnId, directory, reason)
      } catch {
        // Listener errors must never break other observers or journal processing.
      }
    }
  }
}

export function registerHostTurnObserverListener(listener: TurnObserverListener): () => void {
  hostTurnObserverListeners.add(listener)
  return () => {
    hostTurnObserverListeners.delete(listener)
  }
}

export function getHostTurnObserverListener(): TurnObserverListener | undefined {
  return hostTurnObserverListeners.size > 0 ? hostTurnObserverListenerProxy : undefined
}

export type TurnObserverNotifier = {
  started(sessionId: string, turnId: string, directory: string): void
  attributed(
    sessionId: string,
    turnId: string,
    directory: string,
    files: TurnChangesFile[],
    editedOutside: string[]
  ): void
  unattributed(
    sessionId: string,
    turnId: string,
    directory: string,
    reason: TurnObserverUnattributedReason
  ): void
  unattributedResolved(
    workspace: (sessionId: string) => Promise<{ directory: string } | null>,
    sessionId: string,
    turnId: string,
    reason: TurnObserverUnattributedReason
  ): Promise<void>
  evicted(
    workspace: (sessionId: string) => Promise<{ directory: string } | null>,
    sessionId: string,
    turns: Iterable<{ turnId: string; before: Promise<{ kind: string; directory?: string }> }>,
    unstartedTurnIds: Iterable<string>,
    track: (work: Promise<unknown>) => void
  ): void
}

export function createTurnObserverNotifier(
  getListener: () => TurnObserverListener | undefined,
  getLogger: () => StructuredAgentSessionLogger
): TurnObserverNotifier {
  const started = (sessionId: string, turnId: string, directory: string): void => {
    const listener = getListener()
    if (!listener) {
      return
    }
    try {
      listener.turnStarted(sessionId, turnId, directory)
    } catch (error) {
      getLogger().warn('turnStarted listener failed', {
        scope: 'turn-changes',
        sessionId,
        turnId,
        error
      })
    }
  }

  const attributed = (
    sessionId: string,
    turnId: string,
    directory: string,
    files: TurnChangesFile[],
    editedOutside: string[]
  ): void => {
    const listener = getListener()
    if (!listener) {
      return
    }
    try {
      listener.turnAttributed(sessionId, turnId, directory, files, editedOutside)
    } catch (error) {
      getLogger().warn('turnAttributed listener failed', {
        scope: 'turn-changes',
        sessionId,
        turnId,
        error
      })
    }
  }

  const unattributed = (
    sessionId: string,
    turnId: string,
    directory: string,
    reason: TurnObserverUnattributedReason
  ): void => {
    const listener = getListener()
    if (!listener) {
      return
    }
    try {
      listener.turnUnattributed(sessionId, turnId, directory, reason)
    } catch (error) {
      getLogger().warn('turnUnattributed listener failed', {
        scope: 'turn-changes',
        sessionId,
        turnId,
        reason,
        error
      })
    }
  }

  const unattributedResolved = async (
    workspace: (sessionId: string) => Promise<{ directory: string } | null>,
    sessionId: string,
    turnId: string,
    reason: TurnObserverUnattributedReason
  ): Promise<void> => {
    const resolved = await workspace(sessionId)
    if (resolved) {
      unattributed(sessionId, turnId, resolved.directory, reason)
    }
  }

  const evicted = (
    workspace: (sessionId: string) => Promise<{ directory: string } | null>,
    sessionId: string,
    turns: Iterable<{ turnId: string; before: Promise<{ kind: string; directory?: string }> }>,
    unstartedTurnIds: Iterable<string>,
    track: (work: Promise<unknown>) => void
  ): void => {
    if (!getListener()) {
      return
    }
    for (const watched of turns) {
      track(
        watched.before.then((before) => {
          if (before.kind !== 'none' && before.directory !== undefined) {
            unattributed(sessionId, watched.turnId, before.directory, 'evicted')
          }
        })
      )
    }
    for (const turnId of unstartedTurnIds) {
      track(unattributedResolved(workspace, sessionId, turnId, 'evicted'))
    }
  }

  return { started, attributed, unattributed, unattributedResolved, evicted }
}
