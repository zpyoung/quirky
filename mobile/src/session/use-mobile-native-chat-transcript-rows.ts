// How the structured lane's rows draw, from the planner desktop shares: which stretches of calls
// and thoughts draw as one work run, where a time stamp sits, and how each turn's footer reads.
// Each row is split into its ordered parts (prose blocks, then calls) before planning, and the
// plan maps back onto the rows the list draws.

import { useMemo } from 'react'
import type { NativeChatResolvedPrompt } from '../../../src/shared/native-chat-resolution-receipt'
import { deriveNativeChatRowContent } from '../../../src/shared/native-chat-row-content'
import { nativeChatAskRunBlocks } from '../../../src/shared/native-chat-ask-row'
import {
  nativeChatTurnFoldRow,
  type NativeChatTurnFoldRow
} from '../../../src/shared/native-chat-turn-fold'
import {
  nativeChatTurnLayout,
  nativeChatTurnLifecycle,
  type NativeChatTurnEnding,
  type NativeChatTurnRowKind
} from '../../../src/shared/native-chat-turn-layout'
import {
  nativeChatRowRendersProse,
  nativeChatRowSpeaksOrActs
} from '../../../src/shared/native-chat-trailing-run'
import {
  NATIVE_CHAT_OWNER_PRODUCER,
  NATIVE_CHAT_ROOT_PRODUCER,
  nativeChatLegacyTranscriptKey,
  planNativeChatTranscript,
  type NativeChatTranscriptEntry
} from '../../../src/shared/native-chat-transcript-plan'
import type { NativeChatTimeStamp } from '../../../src/shared/native-chat-transcript-stamps'
import { nativeChatMessagePlainText } from './mobile-native-chat-message-plain-text'
import type { NativeChatTurnStatus } from './use-mobile-native-chat-turn-status'
import { isToolCallBlock, type NativeChatMessage } from '../../../src/shared/native-chat-types'
import { nativeChatWorkRunMember } from '../../../src/shared/native-chat-work-run'

type TranscriptRows = {
  rows: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  receipts: ReadonlyMap<string, NativeChatResolvedPrompt> | null | undefined
}

export type MobileNativeChatWorkRuns = {
  /** Each run's first row, with every member in order. */
  heads: ReadonlyMap<number, readonly NativeChatMessage[]>
  /** The later members, which their first row draws. */
  joined: ReadonlySet<number>
}

/** What the shared plan decides for the phone's rows. */
export type MobileNativeChatTranscriptPlan = {
  workRuns: MobileNativeChatWorkRuns
  /** The time stamp drawn above a row, by row index. */
  stamps: ReadonlyMap<number, NativeChatTimeStamp>
}

/** A row as the planner reads it: its prose blocks as bubbles, then its calls as steps. A row
 *  whose calls keep their own row (an ask, a roster, a receipt) is one card after its prose. */
function rowEntries(
  message: NativeChatMessage,
  turnKey: string,
  hasReceipt: boolean,
  liveReasoningId: string | undefined
): NativeChatTranscriptEntry[] {
  const at = (part: string | number | undefined, kind: NativeChatTranscriptEntry['kind']) => ({
    key: nativeChatLegacyTranscriptKey(message.id, part),
    turnKey,
    producerKey: message.role === 'user' ? NATIVE_CHAT_OWNER_PRODUCER : NATIVE_CHAT_ROOT_PRODUCER,
    kind,
    ...(message.timestamp === null ? {} : { observedAt: message.timestamp })
  })
  if (hasReceipt) {
    return [at(undefined, 'card')]
  }
  if (message.role === 'user') {
    return [at(undefined, 'prose')]
  }
  if (message.role === 'system') {
    return [at(undefined, 'card')]
  }
  const content = deriveNativeChatRowContent(message.blocks)
  if (message.role === 'reasoning') {
    // the live line owns the open thought, so it neither joins nor ends a run here
    const draws = message.id !== liveReasoningId && content.markdown.trim().length > 0
    return [at(undefined, draws ? 'thought' : 'invisible')]
  }
  const prose: NativeChatTranscriptEntry[] = message.blocks.flatMap((block, index) =>
    block.type === 'text' && block.text.trim() !== '' ? [at(`text:${index}`, 'prose')] : []
  )
  if (prose.length === 0 && content.hasImages) {
    prose.push(at('images', 'prose'))
  }
  if (content.tools.length === 0 && content.subagentGroups.length === 0) {
    return prose.length > 0 ? prose : [at(undefined, 'invisible')]
  }
  const member = nativeChatWorkRunMember(message, false, false)
  if (member === null) {
    return [...prose, at('card', 'card')]
  }
  const steps = message.blocks.flatMap((block, index) =>
    isToolCallBlock(block) ? [at(block.callId ?? `tool:${index}`, 'tool')] : []
  )
  return [...prose, ...steps]
}

/** The shared plan over the phone's rows, mapped back to row indexes: a run draws at the row of
 *  its first step, and a run of thoughts alone leaves each thought on its own row. */
function mobileNativeChatTranscriptPlan({
  rows,
  turnKeys,
  receipts,
  completedByTurn,
  liveReasoningId
}: TranscriptRows & {
  completedByTurn: Readonly<Record<string, NativeChatTurnStatus>>
  liveReasoningId: string | undefined
}): MobileNativeChatTranscriptPlan {
  const rowOf = new Map<string, number>()
  const entries: NativeChatTranscriptEntry[] = []
  const turnStarts = new Map<string, number | null>()
  for (const [index, message] of rows.entries()) {
    const turnKey = turnKeys[index] ?? ''
    if (!turnStarts.has(turnKey) || turnStarts.get(turnKey) === null) {
      turnStarts.set(turnKey, completedByTurn[turnKey]?.startedAt ?? message.timestamp)
    }
    for (const entry of rowEntries(
      message,
      turnKey,
      receipts?.has(message.id) === true,
      liveReasoningId
    )) {
      rowOf.set(entry.key, index)
      entries.push(entry)
    }
  }
  const planned = planNativeChatTranscript(entries, {
    turnStarts: [...turnStarts].map(([turnKey, at]) => ({ turnKey, at }))
  })
  const heads = new Map<number, readonly NativeChatMessage[]>()
  const joined = new Set<number>()
  const stamps = new Map<number, NativeChatTimeStamp>()
  const kinds = new Map(entries.map((entry) => [entry.key, entry.kind]))
  let pendingStamp: NativeChatTimeStamp | null = null
  for (const row of planned) {
    if (row.kind === 'stamp') {
      pendingStamp = { at: row.at, showDate: row.showDate }
      continue
    }
    const first = rowOf.get(row.kind === 'run' ? row.key : row.sourceKey)
    if (pendingStamp && first !== undefined) {
      stamps.set(first, pendingStamp)
    }
    pendingStamp = null
    if (row.kind !== 'run' || !row.stepKeys.some((key) => kinds.get(key) === 'tool')) {
      continue
    }
    const members = [...new Set(row.stepKeys.flatMap((key) => rowOf.get(key) ?? []))]
    const [head, ...rest] = members
    if (head === undefined) {
      continue
    }
    const prior = heads.get(head) ?? []
    const added = (prior.length > 0 ? rest : members).flatMap((index) => rows[index] ?? [])
    heads.set(head, [...prior, ...added])
    for (const index of rest) {
      joined.add(index)
    }
  }
  return { workRuns: { heads, joined }, stamps }
}

const NO_RECEIPTS: ReadonlyMap<string, NativeChatResolvedPrompt> = new Map()
const NO_PLAN: MobileNativeChatTranscriptPlan = {
  workRuns: { heads: new Map(), joined: new Set() },
  stamps: new Map()
}

/** What a turn's footer needs beyond the turn's timing: how it ended, and the answer to copy. */
export type MobileNativeChatTurnFooter = {
  ending: NativeChatTurnEnding
  /** Set only when the ending offers Copy and a row is placed as the answer. */
  copyText: string | null
}

export type MobileNativeChatTurnPlans = {
  /** Each settled turn's footer, under the turn's last drawn row. */
  footers: ReadonlyMap<number, MobileNativeChatTurnFooter>
  /** The running turn's footer, which draws after the live line rather than on a row. */
  liveFooter: (MobileNativeChatTurnFooter & { turnKey: string }) | null
}

const NO_TURN_PLANS: MobileNativeChatTurnPlans = {
  footers: new Map(),
  liveFooter: null
}

const COPY_ENDINGS: ReadonlySet<NativeChatTurnEnding> = new Set([
  'answer',
  'stopped',
  'interrupted'
])

type TurnEntry = {
  kind: NativeChatTurnRowKind
  answerText?: string
}

/** How the shared layout reads one drawn row that is not part of a work run. */
function mobileNativeChatRowKind(
  message: NativeChatMessage,
  foldRow: NativeChatTurnFoldRow,
  hasReceipt: boolean,
  openMarkers: ReadonlySet<string>
): NativeChatTurnRowKind {
  if (message.role === 'reasoning') {
    return 'reasoning'
  }
  if (openMarkers.has(message.id)) {
    return 'pending-ask'
  }
  if (
    hasReceipt ||
    message.role !== 'assistant' ||
    foldRow.outlivesTurn ||
    foldRow.explainsTurn ||
    foldRow.reportsFailure
  ) {
    return 'card'
  }
  const { tools } = deriveNativeChatRowContent(message.blocks)
  const { asks, unansweredAsks } = nativeChatAskRunBlocks(tools)
  if (asks.length > 0) {
    return unansweredAsks.length > 0 ? 'pending-ask' : 'card'
  }
  // A row with prose and calls draws its words above its run, so it reads as narration.
  return tools.length > 0 ? 'work' : 'prose'
}

/** Each turn's ending and the answer its footer copies, on the turn's last drawn row. */
function mobileNativeChatTurnPlans({
  rows,
  turnKeys,
  receipts,
  completedByTurn,
  runningTurnKey,
  isWorking,
  promptPending,
  liveReasoningId,
  workRuns,
  openMarkers
}: TranscriptRows & {
  openMarkers: ReadonlySet<string>
  completedByTurn: Readonly<Record<string, NativeChatTurnStatus>>
  runningTurnKey: string | undefined
  isWorking: boolean
  promptPending: boolean
  liveReasoningId: string | undefined
  workRuns: MobileNativeChatWorkRuns
}): MobileNativeChatTurnPlans {
  const turns = new Map<string, { entries: TurnEntry[]; lastRow: number }>()
  for (const [index, message] of rows.entries()) {
    const turnKey = turnKeys[index]
    if (turnKey === undefined) {
      continue
    }
    const hasReceipt = receipts?.has(message.id) === true
    const turn = turns.get(turnKey) ?? { entries: [], lastRow: index }
    turns.set(turnKey, turn)
    if (message.role === 'user' || workRuns.joined.has(index)) {
      turn.lastRow = index
      continue
    }
    if (workRuns.heads.has(index)) {
      turn.entries.push({ kind: 'work' })
      turn.lastRow = index
      continue
    }
    const foldRow = nativeChatTurnFoldRow(message, turnKey, hasReceipt)
    const draws =
      message.role === 'reasoning'
        ? message.id !== liveReasoningId &&
          deriveNativeChatRowContent(message.blocks).markdown.trim().length > 0
        : foldRow.draws
    if (!draws) {
      continue
    }
    turn.lastRow = index
    const kind = mobileNativeChatRowKind(message, foldRow, hasReceipt, openMarkers)
    turn.entries.push({
      kind,
      ...(kind === 'prose' ? { answerText: nativeChatMessagePlainText(message) } : {})
    })
  }

  const latestTurnKey = turnKeys.findLast((turnKey) => turnKey !== undefined)
  const footers = new Map<number, MobileNativeChatTurnFooter>()
  let liveFooter: MobileNativeChatTurnPlans['liveFooter'] = null
  for (const [turnKey, { entries, lastRow }] of turns) {
    const status = completedByTurn[turnKey]
    // The projection omits an open approval from the rows, so the pending prompt joins the running
    // turn's layout as a row of its own; it sits past `entries`, which every loop below indexes.
    const layoutRows =
      promptPending && turnKey === runningTurnKey
        ? [...entries, { kind: 'pending-ask' as const }]
        : entries
    const layout = nativeChatTurnLayout({
      rows: layoutRows,
      lifecycle: nativeChatTurnLifecycle({
        record:
          turnKey === runningTurnKey
            ? { state: 'running' }
            : status
              ? { state: 'settled', verdict: status.verdict ?? null }
              : null,
        isLatest: turnKey === latestTurnKey,
        sessionWorking: isWorking
      })
    })
    const answerText = entries
      .flatMap((entry, index) =>
        layout.places[index] === 'answer' && entry.answerText ? [entry.answerText] : []
      )
      .join('\n\n')
    const footer: MobileNativeChatTurnFooter = {
      ending: layout.ending,
      copyText: COPY_ENDINGS.has(layout.ending) && answerText.length > 0 ? answerText : null
    }
    if (turnKey === runningTurnKey) {
      liveFooter = { ...footer, turnKey }
    } else if (layout.ending !== 'running' && layout.ending !== 'waiting') {
      // A message queued behind the live turn is no turn of its own yet, so it has no clock.
      footers.set(lastRow, footer)
    }
  }
  return { footers, liveFooter }
}

/** How the structured lane's rows draw: the shared plan's work runs and time stamps, each turn's
 *  footer, and the live frontier. The bridge lane has no turns, so none of it applies there. */
export function useMobileNativeChatTranscriptRows({
  enabled,
  rows,
  turnKeys,
  receipts,
  completedByTurn,
  runningTurnKey,
  isWorking,
  promptPending,
  liveReasoningId,
  openMarkers
}: TranscriptRows & {
  enabled: boolean
  /** Rows of Open markers still open, which wait on the reader as an open ask does. */
  openMarkers: ReadonlySet<string>
  completedByTurn: Readonly<Record<string, NativeChatTurnStatus>>
  /** The turn whose clock is counting, if any. */
  runningTurnKey: string | undefined
  isWorking: boolean
  /** An approval, question or ask is open and waiting on the reader. */
  promptPending: boolean
  liveReasoningId: string | undefined
}): {
  turnPlans: MobileNativeChatTurnPlans
  trailingRunIndex: number
  workRuns: MobileNativeChatWorkRuns
  stamps: ReadonlyMap<number, NativeChatTimeStamp>
} {
  // Liveness is the turn's, not any one call's: the run at the frontier stays live
  // between its calls, and a run the agent has moved past is settled.
  const trailingRunIndex = useMemo(
    () =>
      enabled
        ? rows.findLastIndex((row) =>
            nativeChatRowSpeaksOrActs(row, nativeChatRowRendersProse(row), receipts ?? NO_RECEIPTS)
          )
        : -1,
    [enabled, receipts, rows]
  )
  const { workRuns, stamps } = useMemo(
    () =>
      enabled
        ? mobileNativeChatTranscriptPlan({
            rows,
            turnKeys,
            receipts,
            completedByTurn,
            liveReasoningId
          })
        : NO_PLAN,
    [completedByTurn, enabled, liveReasoningId, receipts, rows, turnKeys]
  )
  const turnPlans = useMemo(
    () =>
      enabled
        ? mobileNativeChatTurnPlans({
            rows,
            turnKeys,
            receipts,
            completedByTurn,
            runningTurnKey,
            isWorking,
            promptPending,
            liveReasoningId,
            workRuns,
            openMarkers
          })
        : NO_TURN_PLANS,
    [
      completedByTurn,
      enabled,
      isWorking,
      liveReasoningId,
      openMarkers,
      promptPending,
      receipts,
      rows,
      runningTurnKey,
      turnKeys,
      workRuns
    ]
  )
  return { turnPlans, trailingRunIndex, workRuns, stamps }
}
