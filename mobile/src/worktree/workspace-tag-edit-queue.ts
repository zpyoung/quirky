import { normalizeTagName } from '../../../src/shared/worktree-tags/worktree-tag-types'
import type { RpcClient } from '../transport/rpc-client'
import { sendTagEdit, type TagEdit, type TagEditOutcome } from './workspace-tag-edit'

/** How long an unreachable server's edits wait before the connected phone tries them again. */
export const TAG_EDIT_RETRY_MS = 5_000

export type TagEditStatus = {
  /** Oldest first. */
  pending: readonly TagEdit[]
  /** The tag of the last refused edit, and why the edit was dropped. */
  failure: string | null
}

type SettledListener = (
  edit: TagEdit,
  outcome: Exclude<TagEditOutcome, { kind: 'waiting' }>
) => void

/** Two edits with one slot set the same value, so the later one replaces the earlier. */
function editSlot(edit: TagEdit): string {
  const name = normalizeTagName(edit.name)
  return edit.kind === 'assign'
    ? `assign\0${edit.rowIdentity}\0${name}`
    : `recolor\0${edit.host ?? ''}\0${name}`
}

/**
 * A paired computer's tag edits until each host answers. Edits made offline wait here and go out
 * on reconnect, in order. It outlives the screen but not the app.
 */
export class WorkspaceTagEditQueue {
  private status: TagEditStatus = { pending: [], failure: null }
  /** One per open screen; the newest is the one that sends. */
  private readonly attached: { client: RpcClient }[] = []
  /** Counts connections: a reconnect keeps the same client and makes every host worth trying again. */
  private connection = 0
  private inFlight: TagEdit | null = null
  private pumping = false
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private readonly listeners = new Set<() => void>()
  private readonly settledListeners = new Set<SettledListener>()

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  readonly getStatus = (): TagEditStatus => this.status

  onSettled(listener: SettledListener): () => void {
    this.settledListeners.add(listener)
    return () => this.settledListeners.delete(listener)
  }

  add(edit: TagEdit): void {
    const slot = editSlot(edit)
    // Two can wait: one that went unanswered, and one made while it was out.
    const [first, ...later] = this.status.pending.filter(
      (candidate) => candidate !== this.inFlight && editSlot(candidate) === slot
    )
    // In place, so a recolor queued after the edit that creates its tag still follows it.
    const pending = first
      ? this.status.pending.flatMap((candidate) =>
          candidate === first ? [edit] : later.includes(candidate) ? [] : [candidate]
        )
      : [...this.status.pending, edit]
    this.write({ pending, failure: null })
    void this.pump()
  }

  /** Sends over a connected client until released; with none attached, edits wait. */
  attach(client: RpcClient): () => void {
    const attachment = { client }
    this.attached.push(attachment)
    this.connection += 1
    this.clearRetry()
    void this.pump()
    return () => {
      this.attached.splice(this.attached.indexOf(attachment), 1)
      if (this.attached.length === 0) {
        this.clearRetry()
      }
    }
  }

  clearFailure(): void {
    if (this.status.failure !== null) {
      this.write({ ...this.status, failure: null })
    }
  }

  private async pump(): Promise<void> {
    if (this.pumping) {
      return
    }
    this.pumping = true
    let unreached = new Set<TagEdit['host']>()
    let triedOn = this.connection
    for (;;) {
      const client = this.attached.at(-1)?.client
      if (this.connection !== triedOn) {
        triedOn = this.connection
        unreached = new Set()
      }
      const edit = this.status.pending.find((candidate) => !unreached.has(candidate.host))
      if (!client || !edit) {
        break
      }
      this.inFlight = edit
      const outcome = await sendTagEdit(client, edit)
      this.inFlight = null
      if (outcome.kind === 'waiting') {
        unreached.add(edit.host)
        continue
      }
      // First, so the settled value is in place before the edit stops standing in for it.
      this.settledListeners.forEach((listener) => listener(edit, outcome))
      this.write({
        pending: this.status.pending.filter((candidate) => candidate !== edit),
        failure:
          outcome.kind === 'refused' ? `${edit.name}: ${outcome.message}` : this.status.failure
      })
    }
    this.pumping = false
    if (this.attached.length > 0 && this.status.pending.length > 0) {
      this.clearRetry()
      this.retryTimer = setTimeout(() => void this.pump(), TAG_EDIT_RETRY_MS)
    }
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }

  private write(status: TagEditStatus): void {
    this.status = status
    this.listeners.forEach((listener) => listener())
  }
}

const queues = new Map<string, WorkspaceTagEditQueue>()

/** The queue for one paired computer, kept while the app runs so leaving the screen loses nothing. */
export function workspaceTagEditQueue(hostId: string): WorkspaceTagEditQueue {
  let queue = queues.get(hostId)
  if (!queue) {
    queue = new WorkspaceTagEditQueue()
    queues.set(hostId, queue)
  }
  return queue
}

/** A row's own tags as they will read once its waiting edits land. */
export function tagsWithPendingEdits(
  tags: readonly string[],
  rowIdentity: string,
  pending: readonly TagEdit[]
): string[] {
  let next = [...tags]
  for (const edit of pending) {
    if (edit.kind === 'assign' && edit.rowIdentity === rowIdentity) {
      const key = normalizeTagName(edit.name)
      const held = next.some((name) => normalizeTagName(name) === key)
      if (edit.assigned && !held) {
        next.push(edit.name)
      } else if (!edit.assigned && held) {
        next = next.filter((name) => normalizeTagName(name) !== key)
      }
    }
  }
  return next
}
