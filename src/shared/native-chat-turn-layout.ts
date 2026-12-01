// Which rows of one agent turn are interim work, which are cards, which are the answer, and
// how the turn ended. Desktop and mobile both draw from this one rule, so a turn never reads
// differently on the two surfaces. Pure: nothing here reads a clock or a platform API.

import type { AgentTurnOutcome } from './agent-turn-outcome'
import { NATIVE_CHAT_TURN_STATUS_COPY } from './native-chat-turn-status'

export type NativeChatTurnRowKind = 'prose' | 'reasoning' | 'work' | 'card' | 'pending-ask'
export type NativeChatTurnPlace = 'rail' | 'card' | 'answer'
export type NativeChatTurnLifecycle = 'running' | 'completed' | 'stopped' | 'failed' | 'interrupted'
export type NativeChatTurnEnding =
  | 'running'
  | 'waiting'
  | 'answer'
  | 'no-reply'
  | 'stopped'
  | 'failed'
  | 'interrupted'
export type NativeChatTurnLayout = {
  /** Same length and order as the input rows. */
  places: readonly NativeChatTurnPlace[]
  ending: NativeChatTurnEnding
  foldable: boolean
  stub: { notes: number; reasoningMs: number; toolRuns: number }
}

export type NativeChatTurnFooterKey =
  | 'footerWorking'
  | 'footerDone'
  | 'footerNoReplyNoTime'
  | 'footerStoppedNoTime'
  | 'footerFailedNoTime'
  | 'footerInterruptedNoTime'
  | 'footerWaiting'
  | 'footerWorked'
  | 'footerNoReply'
  | 'footerStopped'
  | 'footerFailed'
  | 'footerInterrupted'

/**
 * Place one turn's rows and read how it ended.
 *
 * Reasoning and work always sit on the rail, and so does any prose at or before the last of them:
 * that prose is narration, not the answer. Prose after the last reasoning or work row is the
 * answer. Cards and pending asks are always cards and never demote the prose around them.
 *
 * `rows` belong to one turn, in journal order, with rows that draw nothing already omitted.
 */
export function nativeChatTurnLayout({
  rows,
  lifecycle
}: {
  rows: readonly { kind: NativeChatTurnRowKind; durationMs?: number }[]
  lifecycle: NativeChatTurnLifecycle
}): NativeChatTurnLayout {
  const lastWorkIndex = rows.findLastIndex((row) => row.kind === 'reasoning' || row.kind === 'work')
  const places = rows.map((row, index): NativeChatTurnPlace => {
    switch (row.kind) {
      case 'reasoning':
      case 'work':
        return 'rail'
      case 'card':
      case 'pending-ask':
        return 'card'
      case 'prose':
        return index <= lastWorkIndex ? 'rail' : 'answer'
    }
  })

  const ending = turnEnding(
    lifecycle,
    rows.some((row) => row.kind === 'pending-ask'),
    places.includes('answer')
  )

  let notes = 0
  let toolRuns = 0
  let reasoningMs = 0
  for (const [index, row] of rows.entries()) {
    if (row.kind === 'prose' && places[index] === 'rail') {
      notes += 1
    } else if (row.kind === 'work') {
      toolRuns += 1
    } else if (row.kind === 'reasoning') {
      reasoningMs += row.durationMs ?? 0
    }
  }

  return {
    places,
    ending,
    foldable: ending === 'answer' && places.includes('rail'),
    stub: { notes, reasoningMs, toolRuns }
  }
}

function turnEnding(
  lifecycle: NativeChatTurnLifecycle,
  hasPendingAsk: boolean,
  hasAnswer: boolean
): NativeChatTurnEnding {
  switch (lifecycle) {
    case 'running':
      return hasPendingAsk ? 'waiting' : 'running'
    case 'completed':
      return hasAnswer ? 'answer' : 'no-reply'
    case 'stopped':
    case 'failed':
    case 'interrupted':
      return lifecycle
  }
}

/** Whether a turn draws its stub in place of its rail: only a foldable turn that is neither the
 *  latest nor opened by the reader. */
export function nativeChatTurnFolded({
  layout,
  isLatest,
  expanded
}: {
  layout: NativeChatTurnLayout
  isLatest: boolean
  expanded: boolean
}): boolean {
  return layout.foldable && !isLatest && !expanded
}

/** The folded stub's summary, for example `3 notes · thought 8s · 3 tool runs`. Parts with a
 *  zero count are left out; an all-zero stub reads as an empty string. */
export function nativeChatTurnStubLabel(stub: NativeChatTurnLayout['stub']): string {
  const copy = NATIVE_CHAT_TURN_STATUS_COPY
  const parts: string[] = []
  if (stub.notes > 0) {
    parts.push(
      stub.notes === 1 ? copy.stubNote : copy.stubNotes.replace('{{count}}', String(stub.notes))
    )
  }
  if (stub.reasoningMs > 0) {
    const seconds = Math.max(1, Math.round(stub.reasoningMs / 1000))
    parts.push(copy.stubThought.replace('{{value0}}', formatNativeChatTurnClock(seconds)))
  }
  if (stub.toolRuns > 0) {
    parts.push(
      stub.toolRuns === 1
        ? copy.stubToolRun
        : copy.stubToolRuns.replace('{{count}}', String(stub.toolRuns))
    )
  }
  return parts.join(' · ')
}

/**
 * The single mapping from the host's record of a turn to its lifecycle, so desktop and mobile
 * agree on how a turn ended. With no record, only the latest turn of a working session is live.
 */
export function nativeChatTurnLifecycle({
  record,
  isLatest,
  sessionWorking
}: {
  record: { state: 'running' } | { state: 'settled'; verdict: AgentTurnOutcome | null } | null
  isLatest: boolean
  sessionWorking: boolean
}): NativeChatTurnLifecycle {
  if (record === null) {
    return isLatest && sessionWorking ? 'running' : 'completed'
  }
  if (record.state === 'running') {
    return 'running'
  }
  switch (record.verdict) {
    case 'failure':
      return 'failed'
    case 'cancellation':
    case 'superseded':
      return 'stopped'
    case 'interruption':
    case 'unconfirmed':
      return 'interrupted'
    case 'success':
    case null:
      return 'completed'
  }
}

/** A turn clock: `12s`, then `1m 05s`, then `1h 02m 05s`. Negative or non-finite input reads `0s`. */
export function formatNativeChatTurnClock(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  if (total < 60) {
    return `${total}s`
  }
  const pad = (value: number): string => String(value).padStart(2, '0')
  const minutes = Math.floor(total / 60)
  const remainingSeconds = total % 60
  if (minutes < 60) {
    return `${minutes}m ${pad(remainingSeconds)}s`
  }
  return `${Math.floor(minutes / 60)}h ${pad(minutes % 60)}m ${pad(remainingSeconds)}s`
}

/**
 * The footer's copy key, formatted duration and tone for a turn's ending. `seconds: null` means
 * the turn has no recorded duration, which selects the no-time key and a null duration. A running
 * or waiting turn always has a clock, so a null there reads as `0s`.
 */
export function describeNativeChatTurnFooter({
  ending,
  seconds
}: {
  ending: NativeChatTurnEnding
  seconds: number | null
}): { key: NativeChatTurnFooterKey; duration: string | null; tone: 'muted' | 'live' | 'failure' } {
  if (ending === 'running' || ending === 'waiting') {
    return {
      key: ending === 'running' ? 'footerWorking' : 'footerWaiting',
      duration: formatNativeChatTurnClock(seconds ?? 0),
      tone: 'live'
    }
  }
  const timed = seconds !== null
  const duration = timed ? formatNativeChatTurnClock(seconds) : null
  switch (ending) {
    case 'answer':
      return { key: timed ? 'footerWorked' : 'footerDone', duration, tone: 'muted' }
    case 'no-reply':
      return { key: timed ? 'footerNoReply' : 'footerNoReplyNoTime', duration, tone: 'muted' }
    case 'stopped':
      return { key: timed ? 'footerStopped' : 'footerStoppedNoTime', duration, tone: 'muted' }
    case 'failed':
      return { key: timed ? 'footerFailed' : 'footerFailedNoTime', duration, tone: 'failure' }
    case 'interrupted':
      return {
        key: timed ? 'footerInterrupted' : 'footerInterruptedNoTime',
        duration,
        tone: 'muted'
      }
  }
}
