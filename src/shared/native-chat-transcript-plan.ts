// What a native chat transcript draws, decided once for desktop and phone. Each client hands in
// its items as ordered entries with stable keys; the plan says which become bubbles, which steps
// form one work run, where cards and notices sit and where a time stamp goes. Pure: no clock,
// no platform API, and no item content beyond the keys, so each client draws its own rows.

import { nativeChatTimeStamps, type NativeChatTurnStart } from './native-chat-transcript-stamps'

/** How the plan reads one entry. `invisible` draws nothing and never ends a run. */
export type NativeChatTranscriptEntryKind =
  | 'prose'
  | 'thought'
  | 'tool'
  | 'skill'
  | 'approval'
  | 'question'
  | 'card'
  | 'notice'
  | 'invisible'

export type NativeChatTranscriptEntry = {
  /** Stable across revisions and pages: {@link nativeChatTranscriptKey} or the legacy fallback. */
  key: string
  turnKey: string
  /** Who wrote it: the owner, the session's own agent or a subagent. Runs never cross producers. */
  producerKey: string
  kind: NativeChatTranscriptEntryKind
  observedAt?: number
  /** For an approval or a question. An open one (`false`) waits above the composer and draws
   *  nothing here; an answered approval is a step and an answered question its own row. */
  answered?: boolean
}

export type NativeChatTranscriptRow =
  | { kind: 'bubble'; key: string; turnKey: string; sourceKey: string }
  /** A work run, keyed by its first step. `boundaryAt`: the recorded time of what closed it, the
   *  next visible row's observation or the turn's observed completion, when known. */
  | { kind: 'run'; key: string; turnKey: string; stepKeys: string[]; boundaryAt?: number }
  | { kind: 'card' | 'notice'; key: string; turnKey: string; sourceKey: string }
  | { kind: 'stamp'; key: string; turnKey: string; at: number; showDate: boolean }

export type NativeChatTranscriptPlanOptions = {
  /** Each turn's start, in display order. A turn left out or without `at` gets no stamp. */
  turnStarts?: readonly NativeChatTurnStart[]
  /** IANA zone the stamps' calendar days are read in; absent means the runtime's own. */
  timeZone?: string
  /** Each settled turn's verified completion on the host's clock, which bounds its last run. */
  turnEndedAt?: ReadonlyMap<string, number>
}

export const NATIVE_CHAT_OWNER_PRODUCER = 'owner'
export const NATIVE_CHAT_ROOT_PRODUCER = 'root'

/** The producer key of a journal row: the root agent, or the subagent that wrote it. */
export function nativeChatProducerKey(subagentId: string | null | undefined): string {
  return subagentId == null ? NATIVE_CHAT_ROOT_PRODUCER : `agent:${subagentId}`
}

/** A step's or bubble's key: unique within a session's journal epoch, stable across revisions.
 *  `part` names one of several blocks one item holds; the first block's key omits it, so an
 *  item that later grows a second block keeps its first key. */
export function nativeChatTranscriptKey({
  sessionId,
  epoch,
  turnKey,
  producerKey,
  itemId,
  part = 0
}: {
  sessionId: string
  epoch: string | number | null | undefined
  turnKey: string
  producerKey: string
  itemId: string
  part?: number
}): string {
  const base = [sessionId, epoch ?? '', turnKey, producerKey, itemId]
  return JSON.stringify(part === 0 ? base : [...base, part])
}

/** The key for a row with no journal identity: its message id, and the tool or block within it. */
export function nativeChatLegacyTranscriptKey(messageId: string, part?: string | number): string {
  return JSON.stringify(part === undefined ? [messageId] : [messageId, part])
}

/** An open approval or question: drawn only above the composer, so it neither joins nor ends a
 *  run. */
function isOpenPrompt(entry: NativeChatTranscriptEntry): boolean {
  return (entry.kind === 'approval' || entry.kind === 'question') && entry.answered === false
}

/** Thoughts, calls, skill uses and answered approvals: what a work run holds. */
export function isNativeChatTranscriptStep(entry: NativeChatTranscriptEntry): boolean {
  switch (entry.kind) {
    case 'thought':
    case 'tool':
    case 'skill':
      return true
    case 'approval':
      return entry.answered === true
    case 'prose':
    case 'question':
    case 'card':
    case 'notice':
    case 'invisible':
      return false
  }
}

function ownRow(entry: NativeChatTranscriptEntry): NativeChatTranscriptRow {
  const at = { key: entry.key, turnKey: entry.turnKey, sourceKey: entry.key }
  switch (entry.kind) {
    case 'prose':
      return { kind: 'bubble', ...at }
    case 'notice':
      return { kind: 'notice', ...at }
    default:
      return { kind: 'card', ...at }
  }
}

/**
 * The transcript's rows in display order, which is the entries' order; nothing is sorted by clock.
 *
 * Every prose entry is its own bubble, so adjacent blocks stay separate. A work run is any
 * nonempty stretch of steps; a visible non-step, a turn change or a producer change ends it, and
 * an invisible entry or an open prompt neither joins nor ends one. An answered question is a row
 * of its own, so it ends the run before it. A turn's stamp, when it has one, sits before the
 * turn's first visible row, so recomputing after a page of older turns arrives moves it with them.
 */
export function planNativeChatTranscript(
  entries: readonly NativeChatTranscriptEntry[],
  options: NativeChatTranscriptPlanOptions = {}
): NativeChatTranscriptRow[] {
  const stamps = nativeChatTimeStamps(options.turnStarts ?? [], {
    ...(options.timeZone === undefined ? {} : { timeZone: options.timeZone })
  })
  const rows: NativeChatTranscriptRow[] = []
  const stamped = new Set<string>()
  let run: Extract<NativeChatTranscriptRow, { kind: 'run' }> | null = null
  let runProducer = ''
  const closeRun = (next: NativeChatTranscriptEntry | null): void => {
    if (!run) {
      return
    }
    const boundaryAt =
      next && next.turnKey === run.turnKey ? next.observedAt : options.turnEndedAt?.get(run.turnKey)
    if (boundaryAt !== undefined) {
      run.boundaryAt = boundaryAt
    }
    run = null
  }
  for (const entry of entries) {
    if (entry.kind === 'invisible' || isOpenPrompt(entry)) {
      continue
    }
    if (!stamped.has(entry.turnKey)) {
      stamped.add(entry.turnKey)
      const stamp = stamps.get(entry.turnKey)
      if (stamp) {
        rows.push({
          kind: 'stamp',
          key: `stamp:${entry.turnKey}`,
          turnKey: entry.turnKey,
          ...stamp
        })
      }
    }
    if (!isNativeChatTranscriptStep(entry)) {
      closeRun(entry)
      rows.push(ownRow(entry))
      continue
    }
    if (run && run.turnKey === entry.turnKey && runProducer === entry.producerKey) {
      run.stepKeys.push(entry.key)
      continue
    }
    closeRun(entry)
    run = { kind: 'run', key: entry.key, turnKey: entry.turnKey, stepKeys: [entry.key] }
    runProducer = entry.producerKey
    rows.push(run)
  }
  closeRun(null)
  return rows
}
