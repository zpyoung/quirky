import type { TrajectoryAttemptReference } from '../../packages/plugin-sdk/trajectory'
import { isAgentSessionContextClear } from '../agent-session-context-clear'
import { parseAgentJournalItemKey } from '../agent-session-journal-item-key'
import {
  agentJournalItemPosition,
  compareAgentJournalPositions
} from '../agent-session-journal-position'
import { isRootAgentJournalItem } from '../agent-session-journal-producer'
import type { AgentJournalPosition, AgentJournalRenderItem } from '../agent-session-journal-types'
import { isRewindUndoItemIdentity, type AgentJournalSwitchItem } from '../agent-session-switch-item'
import {
  JOURNAL_STRETCH_LIMIT,
  type JournalGapReason,
  type JournalStretch,
  type JournalTrajectoryInput
} from './journal-trajectory-types'
import { fingerprintToken } from './trajectory-token'

const START_KEY = 'start'
const LOST_KEY = 'lost'
const LIMIT_KEY = 'limit'
const START: AgentJournalPosition = { sequence: 0, index: 0 }

/** One launch to report: how a stretch's attempt began, or that it was resumed. */
export type JournalLaunch = {
  /** Names the launch within the session. */
  key: string
  stretch: JournalStretch
  /** Null for a launch no journal row records. */
  item: AgentJournalRenderItem | null
  origin:
    | { kind: 'new' | 'resume' }
    | { kind: 'fork' | 'reset'; parent: TrajectoryAttemptReference }
}

type JournalRewinds = NonNullable<JournalTrajectoryInput['rewinds']>

/** An undo brings back the rows the rewind before it dropped, so that rewind's
 *  boundary no longer stands. Undo row keys are unique: the first entry that names one is the undo itself. */
function standingRewinds(rewinds: JournalRewinds): JournalRewinds {
  const undone = new Set<number>()
  const undoRows = new Set<string>()
  for (const [index, { after }] of rewinds.entries()) {
    const identity = after === null ? null : parseAgentJournalItemKey(after)
    if (
      after !== null &&
      identity !== null &&
      isRewindUndoItemIdentity(identity) &&
      !undoRows.has(after)
    ) {
      undoRows.add(after)
      undone.add(index - 1)
    }
  }
  return rewinds.filter((_, index) => !undone.has(index))
}

/** The stretch a row belongs to. `stretches` is in order and covers every place from the start. */
export function stretchAt(
  stretches: readonly JournalStretch[],
  place: AgentJournalPosition
): JournalStretch | null {
  let low = 0
  let high = stretches.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (compareAgentJournalPositions(stretches[middle].from, place) <= 0) {
      low = middle + 1
    } else {
      high = middle
    }
  }
  return stretches[low - 1] ?? null
}

function isRewindRow({ body }: AgentJournalRenderItem): boolean {
  return body.kind === 'switch' && body.origin === 'rewind'
}

/** Splits a chat into attempts from its own rows. An attempt its rows don't prove stays null. */
export class JournalStretches {
  readonly launches: JournalLaunch[] = []
  readonly stretches: JournalStretch[]
  private readonly keys: Set<string>
  private readonly rewinds: JournalRewinds
  /** A later rewind to the same row dropped what followed the earlier one. */
  private readonly rewindAfter = new Map<string | null, number>()
  private lastRewind: number
  private isFull: boolean

  constructor(
    private readonly input: JournalTrajectoryInput,
    private readonly startAttempt: string,
    private readonly addGap: (reason: JournalGapReason, count?: number) => void
  ) {
    this.stretches = this.openingStretches()
    this.keys = new Set(this.stretches.map(({ key }) => key))
    this.isFull = this.keys.has(LIMIT_KEY)
    this.rewinds = standingRewinds(input.rewinds ?? [])
    for (const [index, { after }] of this.rewinds.entries()) {
      this.rewindAfter.set(after, index)
    }
    this.lastRewind = this.rewinds.findLastIndex(({ id }) => this.keys.has(id))
    if (input.fork?.copiedThrough === null) {
      this.endCopy('fork#own', { ...START, index: START.index + 1 })
    }
    if (this.isStartKnown()) {
      this.openRewind(null, START)
    }
  }

  /** Takes rows in journal order. */
  observe(item: AgentJournalRenderItem): void {
    const { body } = item
    const isRoot = isRootAgentJournalItem(item)
    if (isRoot && body.kind === 'switch') {
      this.openSwitch(item, body)
    } else if (isRoot && isAgentSessionContextClear(body)) {
      this.openClear(item)
    } else {
      // A switch whose target couldn't start keeps its row, which then says why.
      this.drop(item.itemId)
      if (isRoot && body.kind === 'fork' && !body.freshStart) {
        this.openFork()
      }
    }
    const { sequence, index } = agentJournalItemPosition(item)
    const next = { sequence, index: index + 1 }
    if (item.itemId === this.input.fork?.copiedThrough) {
      this.endCopy(`${item.itemId}#own`, next)
    }
    if (!isRewindRow(item)) {
      this.openRewind(item.itemId, next)
    }
  }

  finish(): void {
    if (this.stretches.at(-1)?.copied) {
      this.addGap('fork_boundary_unknown')
    }
    const last = this.rewinds.at(-1)
    if (last && !this.isFull && this.isStartKnown() && !this.keys.has(last.id)) {
      this.addGap('rewind_boundary_unknown')
      for (const stretch of this.stretches) {
        stretch.attempt = null
      }
    }
  }

  private isStartKnown(): boolean {
    return this.stretches[0].attempt !== null
  }

  private openingStretches(): JournalStretch[] {
    const { epoch, fork, history, items, removed, rewinds } = this.input
    const opening: JournalStretch = {
      key: START_KEY,
      from: START,
      agent: null,
      attempt: null,
      segment: null,
      copied: fork !== undefined
    }
    if (history.from === 'unknown') {
      return [{ ...opening, agent: history.agent }]
    }
    if (history.from === 'start') {
      const stretch = { ...opening, agent: history.agent, attempt: this.startAttempt }
      if (items.length > 0 || rewinds?.length) {
        this.launch(stretch, null, { kind: 'new' })
      }
      return [stretch]
    }
    if (history.lineage.epoch !== epoch || history.lineage.rewinds !== (rewinds?.length ?? 0)) {
      this.addGap('history_replaced')
      return [opening]
    }
    const gone = new Set(removed)
    const held = history.lineage.stretches
      .filter(({ key }) => !gone.has(key))
      .map((stretch) => ({ ...stretch }))
    if (history.lost) {
      this.addGap('history_lost')
      if (held.at(-1)?.attempt) {
        const { sequence, index } = history.lineage.through
        const from = { sequence, index: index + 1 }
        held.push({ ...opening, key: LOST_KEY, from, copied: false })
      }
    }
    return held.length > 0 ? held : [opening]
  }

  /** The stretch that was open just before `key` began. */
  private before(key: string, place: AgentJournalPosition): JournalStretch | null {
    return stretchAt(
      this.stretches.filter((stretch) => stretch.key !== key),
      place
    )
  }

  private drop(key: string): void {
    if (this.keys.delete(key)) {
      this.stretches.splice(
        this.stretches.findIndex((stretch) => stretch.key === key),
        1
      )
    }
  }

  private open(stretch: JournalStretch): boolean {
    if (this.keys.has(stretch.key)) {
      const held = this.stretches.findIndex(({ key }) => key === stretch.key)
      const [{ segment }] = this.stretches.splice(held, 1)
      stretch.segment ??= segment
    } else if (this.stretches.length >= JOURNAL_STRETCH_LIMIT) {
      if (!this.isFull) {
        this.isFull = true
        this.addGap('stretch_limit')
        this.stretches.push({
          ...stretch,
          key: LIMIT_KEY,
          agent: null,
          attempt: null,
          segment: null
        })
      }
      return false
    }
    this.keys.add(stretch.key)
    this.stretches.push(stretch)
    this.stretches.sort((a, b) => compareAgentJournalPositions(a.from, b.from))
    return true
  }

  private launch(
    stretch: JournalStretch,
    item: AgentJournalRenderItem | null,
    origin: JournalLaunch['origin'],
    key = stretch.attempt
  ): void {
    if (key !== null) {
      this.launches.push({ key, stretch, item, origin })
    }
  }

  private startFrom(
    parent: JournalStretch | null,
    kind: 'fork' | 'reset',
    stretch: JournalStretch,
    item: AgentJournalRenderItem | null
  ): void {
    if (!this.open(stretch)) {
      return
    }
    const reference = this.reference(parent)
    if (reference) {
      this.launch(stretch, item, { kind, parent: reference })
    } else {
      this.addGap(parent?.copied ? 'fork_parent_unknown' : 'parent_attempt_unknown')
    }
  }

  private reference(parent: JournalStretch | null): TrajectoryAttemptReference | null {
    if (parent?.copied) {
      return this.input.fork?.parent ?? null
    }
    const { host, session, run } = this.input.scope
    return parent?.attempt ? { host, session, run, attempt: parent.attempt } : null
  }

  private attemptOf(...key: readonly string[]): string {
    return fingerprintToken('attempt', this.input.scope.session, ...key)
  }

  private openFork(): void {
    const [start] = this.stretches
    if (start.key === START_KEY) {
      start.copied = true
    }
  }

  /** Where a forked chat's own work begins. */
  private endCopy(key: string, from: AgentJournalPosition): void {
    const copy = this.before(key, from)
    if (!copy?.copied || this.keys.has(key)) {
      return
    }
    const isProven = this.isStartKnown() || this.rewinds.length === 0
    const attempt = isProven ? this.startAttempt : null
    const stretch = { ...copy, key, from, attempt, copied: false }
    const parent = this.input.fork?.parent
    if (!this.open(stretch)) {
      return
    }
    if (parent) {
      this.launch(stretch, null, { kind: 'fork', parent })
    } else {
      this.addGap('fork_parent_unknown')
    }
  }

  private openRewind(after: string | null, from: AgentJournalPosition): void {
    const rewind = this.rewindOf(after)
    if (!rewind || this.isFull || this.keys.has(rewind.id)) {
      return
    }
    const parent = this.before(rewind.id, from)
    this.startFrom(
      parent,
      'reset',
      {
        key: rewind.id,
        from,
        agent: parent?.agent ?? null,
        attempt: rewind.attempt,
        segment: parent?.segment ?? null,
        copied: false
      },
      null
    )
  }

  /** The rewind that ended at this row. Row keys are used again, so an older rewind can name one
   *  that a later rewind dropped: the boundaries that still stand are in order. */
  private rewindOf(after: string | null): { id: string; attempt: string | null } | null {
    const index = this.rewindAfter.get(after)
    if (index === undefined) {
      return null
    }
    const { id } = this.rewinds[index]
    if (index < this.lastRewind && !this.keys.has(id)) {
      return null
    }
    this.lastRewind = Math.max(this.lastRewind, index)
    const isProven = this.isStartKnown() || index === this.rewinds.length - 1
    return { id, attempt: isProven ? this.attemptOf(id) : null }
  }

  private openClear(item: AgentJournalRenderItem): void {
    const from = agentJournalItemPosition(item)
    const parent = this.before(item.itemId, from)
    if (parent?.copied) {
      return
    }
    this.startFrom(
      parent,
      'reset',
      {
        key: item.itemId,
        from,
        agent: parent?.agent ?? null,
        attempt: this.attemptOf(item.itemId),
        segment: parent?.segment ?? null,
        copied: false
      },
      item
    )
  }

  private openSwitch(item: AgentJournalRenderItem, body: AgentJournalSwitchItem): void {
    const from = agentJournalItemPosition(item)
    const rewind = isRewindRow(item) ? this.rewindOf(item.itemId) : null
    const key = rewind?.id ?? item.itemId
    const previous = this.before(key, from)
    // A forked chat also holds the fork rows of the chats it came from, so one proves no boundary.
    if (previous && (body.origin === 'fork' || (previous.copied && !rewind))) {
      previous.agent = body.toAgent
      previous.segment = body.toSegmentId
      return
    }
    if (previous) {
      previous.segment = body.fromSegmentId
      previous.agent = body.fromAgent
    }
    const stretch: JournalStretch = {
      key,
      from,
      agent: body.toAgent,
      // A rewind frees its rows' keys. A segment ID is never used again.
      attempt: rewind ? rewind.attempt : this.attemptOf(key, body.toSegmentId),
      segment: body.toSegmentId,
      copied: false
    }
    if (body.origin === 'rewind' || !body.resumed) {
      this.startFrom(previous, body.origin === 'rewind' ? 'reset' : 'fork', stretch, item)
      return
    }
    stretch.attempt = this.resumedAttempt(body.toSegmentId, from)
    if (stretch.attempt === null) {
      this.addGap('resume_target_unknown')
    }
    if (!this.open(stretch) || stretch.attempt === null) {
      return
    }
    if (previous?.attempt) {
      this.launch(stretch, item, { kind: 'resume' }, this.attemptOf(key, previous.attempt))
    } else {
      this.addGap('parent_attempt_unknown')
    }
  }

  private resumedAttempt(segment: string, from: AgentJournalPosition): string | null {
    return (
      this.stretches.findLast(
        (stretch) =>
          stretch.segment === segment && compareAgentJournalPositions(stretch.from, from) < 0
      )?.attempt ?? null
    )
  }
}
