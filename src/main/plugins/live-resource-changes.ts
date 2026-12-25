import {
  applyResourceFrame,
  LIVE_RESOURCE_CONTRACT,
  LIVE_RESOURCE_LIMITS,
  resolveResourceResume,
  type ResourceChange,
  type ResourceCursor,
  type ResourceFrameRefusal,
  type ResourceSnapshot,
  type ResourceView
} from '../../packages/plugin-sdk/live-resources'

/** Removals kept for readers that fell behind. A reader that missed more gets the whole view. */
const KEPT_REMOVALS = 256

/** Where one reader is. It is all the host keeps for a reader, however far behind it falls. */
export type ResourcePosition = {
  cursor: ResourceCursor | null
  /** The unbroken run of changes the cursor came from. Null trusts the cursor alone. */
  run: number | null
  /** The last version delivered. A change in freshness or health counts too. */
  seen: number
}

/** A position whose next frame has to replace the whole view. */
export function brokenPosition(cursor: ResourceCursor | null): ResourcePosition {
  return { cursor, run: -1, seen: -1 }
}

/** The newest view of one resource, and enough about its changes to bring any reader up to date. */
export class LiveResourceChanges {
  view: ResourceView | null = null
  private version = 0
  private run = 0
  private bytes = 0
  private oldestRevision = 0
  private readonly records = new Map<string, { revision: number; bytes: number }>()
  private readonly removals = new Map<string, number>()

  /** Takes the provider's answer, or says why it can't follow the held view and keeps that view. */
  accept(frame: ResourceSnapshot | ResourceChange): ResourceFrameRefusal | null {
    const next = applyResourceFrame(this.view, frame, {
      resource: frame.address,
      schemas: [frame.address.schema]
    })
    if (next.status !== 'updated') {
      return next.status === 'refused' ? next.reason : 'malformed'
    }
    const { revision } = next.view.cursor
    const incoming = (frame.kind === 'snapshot' ? frame.records : frame.changed).map((record) => ({
      id: record.id,
      bytes: Buffer.byteLength(JSON.stringify(record))
    }))
    const outgoing =
      frame.kind === 'snapshot'
        ? [...this.records.keys()]
        : [...frame.removed, ...incoming.map(({ id }) => id)]
    const freed = outgoing.reduce((sum, id) => sum + (this.records.get(id)?.bytes ?? 0), 0)
    const bytes = incoming.reduce((sum, record) => sum + record.bytes, this.bytes - freed)
    // Each change can be small enough while the view they add up to is not.
    if (bytes > LIVE_RESOURCE_LIMITS.bytes) {
      return 'too_large'
    }

    outgoing.forEach((id) => this.records.delete(id))
    if (frame.kind === 'snapshot') {
      this.run += 1
      this.removals.clear()
      this.oldestRevision = revision + 1
    } else {
      frame.removed.forEach((id) => this.recordRemoval(id, revision))
    }
    for (const { id, bytes: size } of incoming) {
      this.records.set(id, { revision, bytes: size })
      this.removals.delete(id)
    }
    this.bytes = bytes
    this.view = next.view
    this.version += 1
    return null
  }

  /** Marks the view stale without extending how long it may be shown. */
  markUnreachable(): void {
    if (this.view && this.view.health.state !== 'unreachable') {
      this.view = { ...this.view, health: { state: 'unreachable', reason: 'provider_failed' } }
      this.version += 1
    }
  }

  /** What a reader at `position` is missing, as one frame. Null when it is up to date. */
  after(
    position: ResourcePosition
  ): { frame: ResourceSnapshot | ResourceChange; position: ResourcePosition } | null {
    const { view } = this
    if (!view || position.seen === this.version) {
      return null
    }
    const { records, ...current } = view
    const envelope = { contract: LIVE_RESOURCE_CONTRACT, ...current }
    const reached = { cursor: view.cursor, run: this.run, seen: this.version }
    const resume = position.cursor && this.resume(view, position.cursor, position.run)
    if (resume?.ok) {
      const base = resume.afterRevision
      const changed = [...records].flatMap(([id, value]) =>
        (this.records.get(id)?.revision ?? 0) > base ? [{ id, value }] : []
      )
      const removed = [...this.removals].flatMap(([id, revision]) => (revision > base ? [id] : []))
      if (changed.length + removed.length <= LIVE_RESOURCE_LIMITS.records) {
        return { frame: { ...envelope, kind: 'change', base, changed, removed }, position: reached }
      }
    }
    return {
      frame: {
        ...envelope,
        kind: 'snapshot',
        reset: resume ? (resume.ok ? 'cursor_compacted' : resume.reset) : null,
        records: [...records].map(([id, value]) => ({ id, value }))
      },
      position: reached
    }
  }

  private recordRemoval(id: string, revision: number): void {
    this.removals.delete(id)
    this.removals.set(id, revision)
    for (const [oldest, removedAt] of this.removals) {
      if (this.removals.size <= KEPT_REMOVALS) {
        return
      }
      this.removals.delete(oldest)
      this.oldestRevision = removedAt + 1
    }
  }

  private resume(view: ResourceView, cursor: ResourceCursor, run: number | null) {
    const { schema, epoch, revision } = view.cursor
    if (cursor.schema !== schema) {
      return { ok: false as const, reset: 'schema_changed' as const }
    }
    const isBroken = run !== null && run !== this.run
    return resolveResourceResume(
      { epoch, revision, oldestRevision: isBroken ? Infinity : this.oldestRevision },
      cursor
    )
  }
}
