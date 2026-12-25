import { useStore } from 'zustand'
import { useAppStore } from '@/store'
import type { LoopSnapshot } from '../../../shared/fork-loops/loop-types'
import {
  HOST_TERMINAL_SURFACE_SEPARATOR,
  toHostSessionTabId
} from '../../../shared/terminal-surface-id'
import {
  LOCAL_LOOP_HOST,
  loopContactBlock,
  loopHostContact,
  loopOwnerEnvironmentId,
  type LoopHost,
  type LoopHostContact
} from './loop-host'
import { selectLoopForPaneKey } from './loops-slice'
import { pairedLoopsStore, type PairedLoopRead } from './paired-loops-store'

/** The loop a terminal pane shows, with the host its actions go to. */
export type PaneLoop = {
  /** Unique across hosts, unlike `loop.id`. */
  key: string
  paneKey: string
  loop: LoopSnapshot
  host: LoopHost
}

type PairedPaneLoop = {
  environmentId: string
  paneKey: string
  loop: LoopSnapshot
  read: PairedLoopRead
}

function contestedLoopHost(updatedAt: number | null): LoopHost {
  return { target: null, blocked: 'owner-ambiguous', updatedAt }
}

/** The tab id the owning host uses; this window mirrors a paired host's tab under a prefixed id. */
export function hostTerminalTabId(tabId: string): string {
  return toHostSessionTabId(tabId).split(HOST_TERMINAL_SURFACE_SEPARATOR)[0] ?? tabId
}

function hostPaneKey(paneKey: string): string {
  const leafStart = paneKey.indexOf(':')
  return leafStart === -1
    ? paneKey
    : `${hostTerminalTabId(paneKey.slice(0, leafStart))}${paneKey.slice(leafStart)}`
}

function pairedLoopsForPanes(
  reads: ReadonlyMap<string, PairedLoopRead>,
  paneKeys: readonly string[]
): PairedPaneLoop[] {
  const found: PairedPaneLoop[] = []
  for (const paneKey of paneKeys) {
    const onHost = hostPaneKey(paneKey)
    for (const [environmentId, read] of reads) {
      const loop = read.loops?.find((candidate) => candidate.tab?.paneKey === onHost)
      if (loop) {
        found.push({ environmentId, paneKey, loop, read })
      }
    }
  }
  return found
}

function pairedLoopHost(paired: PairedPaneLoop, contact: LoopHostContact): LoopHost {
  return {
    target: { kind: 'environment', environmentId: paired.environmentId },
    blocked: loopContactBlock(contact) ?? (paired.read.confirmed ? null : 'host-unconfirmed'),
    updatedAt: paired.read.receivedAt
  }
}

/**
 * The loop bound to one of a terminal tab's panes. Actions go only to the workspace's owner: when
 * the owner is contested, or is not the host that reported the loop, it is shown without a target.
 */
export function usePaneLoop(paneKeys: readonly string[]): PaneLoop | null {
  const reads = useStore(pairedLoopsStore, (state) => state.reads)
  const paired = pairedLoopsForPanes(reads, paneKeys)
  // upstream surface suites mock the store without the loops slice
  const localPaneKey = useAppStore((state) =>
    'loopIdByPaneKey' in state
      ? paneKeys.find((paneKey) => selectLoopForPaneKey(state, paneKey))
      : undefined
  )
  const localLoop = useAppStore((state) =>
    localPaneKey === undefined ? undefined : selectLoopForPaneKey(state, localPaneKey)
  )
  const workspaceId = localLoop?.worktreeId ?? paired[0]?.loop.worktreeId
  const owner = useAppStore((state) =>
    workspaceId === undefined ? undefined : loopOwnerEnvironmentId(state, workspaceId)
  )
  const pairedLoop =
    typeof owner === 'string'
      ? paired.find(({ environmentId }) => environmentId === owner)
      : owner === undefined
        ? paired[0]
        : undefined
  const pairedEnvironmentId = pairedLoop?.environmentId
  const contact = useAppStore((state) =>
    pairedEnvironmentId === undefined
      ? 'lost'
      : loopHostContact(state.runtimeStatusByEnvironmentId.get(pairedEnvironmentId))
  )

  const reportedByOwner = typeof owner === 'string' && pairedLoop !== undefined
  if (localLoop && localPaneKey !== undefined && !reportedByOwner) {
    return {
      key: `local:${localLoop.id}`,
      paneKey: localPaneKey,
      loop: localLoop,
      host: owner === null ? LOCAL_LOOP_HOST : contestedLoopHost(null)
    }
  }
  if (!pairedLoop || contact === 'revoked') {
    return null
  }
  return {
    key: `${pairedLoop.environmentId}:${pairedLoop.loop.id}`,
    paneKey: pairedLoop.paneKey,
    loop: pairedLoop.loop,
    host:
      owner === undefined
        ? contestedLoopHost(pairedLoop.read.receivedAt)
        : pairedLoopHost(pairedLoop, contact)
  }
}
