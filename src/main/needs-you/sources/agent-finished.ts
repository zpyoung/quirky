import { holdKeyOf, parseHoldKey } from '../../../shared/avatar/avatar-hold-keys'
import type { InboxItemInput } from '../../../shared/avatar/avatar-types'
import { describeItemOrigin, describeWorkspace } from './item-origin'
import {
  readHostLedger,
  stamped,
  type NeedsYouLedgerReader,
  type NeedsYouResolutionDraft
} from './ledger-port'

/** Whether a workspace still holds the unread flag an agent raised. */
export type WorkspaceUnreadState = 'unread' | 'read' | 'gone'

export type AgentFinishedSourceDeps = {
  ledger: NeedsYouLedgerReader
  now: () => number
}

/**
 * An update for each time an agent finishes in a worktree or folder workspace nobody was looking
 * at. It mirrors the workspace's unread flag: raised when the host marks the workspace unread from
 * an agent, ended with reason `opened` when the flag clears, whoever clears it.
 */
export class AgentFinishedSource {
  constructor(
    private readonly deps: AgentFinishedSourceDeps = { ledger: readHostLedger, now: Date.now }
  ) {}

  /** The host marked `workspaceKey` unread because an agent finished there. */
  noteRaised(workspaceKey: string, at: number): void {
    if (this.openHoldKeyFor(workspaceKey) !== null) {
      return
    }
    const { workspaceLabel } = describeWorkspace(workspaceKey)
    const title = `An agent finished in ${workspaceLabel ?? 'a workspace'}`
    const input: InboxItemInput = {
      kind: 'agent-finished',
      source: { kind: 'workspace-unread', id: workspaceKey, worktreeId: workspaceKey },
      originalText: title,
      floor: null,
      blocked: false,
      informational: true,
      holdKey: holdKeyOf({ kind: 'agent-finished', workspaceKey, at: String(at) }),
      directNotice: null,
      origin: describeItemOrigin({ worktreeId: workspaceKey }),
      title
    }
    this.deps.ledger()?.record(input)
  }

  /** The workspace's unread flag cleared: you opened it, on this computer or your phone. */
  noteOpened(workspaceKey: string): void {
    this.end(workspaceKey, { by: 'you', reason: 'opened' })
  }

  /** The workspace was deleted, so the flag it carried is gone with it. */
  noteGone(workspaceKey: string): void {
    this.end(workspaceKey, { by: 'source', reason: 'source-gone' })
  }

  /** Ends every open item whose workspace no longer holds the flag; `read` is called per workspace. */
  reconcile(read: (workspaceKey: string) => WorkspaceUnreadState): void {
    const ledger = this.deps.ledger()
    for (const item of ledger?.snapshot() ?? []) {
      const key = item.kind === 'agent-finished' ? parseHoldKey(item.holdKey) : null
      if (key?.kind !== 'agent-finished') {
        continue
      }
      const state = read(key.workspaceKey)
      if (state !== 'unread') {
        ledger?.resolve(
          item.holdKey,
          stamped(
            state === 'gone'
              ? { by: 'source', reason: 'source-gone' }
              : { by: 'you', reason: 'opened' },
            this.deps.now
          )
        )
      }
    }
  }

  private end(workspaceKey: string, resolution: NeedsYouResolutionDraft): void {
    const holdKey = this.openHoldKeyFor(workspaceKey)
    if (holdKey !== null) {
      this.deps.ledger()?.resolve(holdKey, stamped(resolution, this.deps.now))
    }
  }

  private openHoldKeyFor(workspaceKey: string): string | null {
    for (const item of this.deps.ledger()?.snapshot() ?? []) {
      const key = item.kind === 'agent-finished' ? parseHoldKey(item.holdKey) : null
      if (key?.kind === 'agent-finished' && key.workspaceKey === workspaceKey) {
        return item.holdKey
      }
    }
    return null
  }
}

const hostSource = new AgentFinishedSource()

/** The host raised a workspace's unread flag from an agent. */
export function noteAgentFinished(workspaceKey: string, at: number): void {
  hostSource.noteRaised(workspaceKey, at)
}

/** A workspace's unread flag was cleared, by opening it or by reading it on the phone. */
export function noteWorkspaceOpened(workspaceKey: string): void {
  hostSource.noteOpened(workspaceKey)
}

/** A workspace was deleted. */
export function noteWorkspaceGone(workspaceKey: string): void {
  hostSource.noteGone(workspaceKey)
}

/** Reconciles open items against the workspaces' current unread flags. */
export function reconcileAgentFinished(read: (workspaceKey: string) => WorkspaceUnreadState): void {
  hostSource.reconcile(read)
}
