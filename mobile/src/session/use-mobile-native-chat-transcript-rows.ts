// Desktop parity: `native-chat-transcript-slots` and `native-chat-transcript-work-runs`. How each
// turn's rows split into rail, cards and answer, which the fold hides, and which unbroken
// stretches draw as one work run.

import { useMemo } from 'react'
import type { NativeChatResolvedPrompt } from '../../../src/shared/native-chat-resolution-receipt'
import { deriveNativeChatRowContent } from '../../../src/shared/native-chat-row-content'
import { nativeChatAskRunBlocks } from '../../../src/shared/native-chat-ask-row'
import {
  nativeChatTurnFoldRow,
  type NativeChatTurnFoldRow
} from '../../../src/shared/native-chat-turn-fold'
import {
  nativeChatTurnFolded,
  nativeChatTurnLayout,
  nativeChatTurnLifecycle,
  nativeChatTurnStubLabel,
  type NativeChatTurnEnding,
  type NativeChatTurnPlace,
  type NativeChatTurnRowKind
} from '../../../src/shared/native-chat-turn-layout'
import {
  nativeChatRowRendersProse,
  nativeChatRowSpeaksOrActs
} from '../../../src/shared/native-chat-trailing-run'
import { nativeChatMessagePlainText } from './mobile-native-chat-message-plain-text'
import type { NativeChatTurnStatus } from './use-mobile-native-chat-turn-status'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import {
  nativeChatWorkRunMember,
  nativeChatWorkRunSpans
} from '../../../src/shared/native-chat-work-run'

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

/** Thoughts sit inside a run rather than splitting it. A row that draws nothing (a blank
 *  thought, or the one the live line discloses) neither joins nor ends one. */
function mobileNativeChatWorkRuns({
  rows,
  turnKeys,
  receipts,
  liveReasoningId
}: TranscriptRows & { liveReasoningId: string | undefined }): MobileNativeChatWorkRuns {
  const spans = nativeChatWorkRunSpans(
    rows.map((message, index) => ({
      // At the top level the live line owns the open thought.
      member: nativeChatWorkRunMember(message, receipts?.has(message.id) === true, false),
      draws:
        message.role !== 'reasoning' ||
        (message.id !== liveReasoningId &&
          deriveNativeChatRowContent(message.blocks).markdown.trim().length > 0),
      scope: turnKeys[index]
    }))
  )
  const heads = new Map<number, readonly NativeChatMessage[]>()
  const joined = new Set<number>()
  for (const [head, ...rest] of spans) {
    if (head === undefined) {
      continue
    }
    heads.set(
      head,
      [head, ...rest].flatMap((index) => rows[index] ?? [])
    )
    for (const index of rest) {
      joined.add(index)
    }
  }
  return { heads, joined }
}

const NO_RECEIPTS: ReadonlyMap<string, NativeChatResolvedPrompt> = new Map()
const NO_WORK_RUNS: MobileNativeChatWorkRuns = { heads: new Map(), joined: new Set() }

/** What a turn's footer needs beyond the turn's timing: how it ended, and the answer to copy. */
export type MobileNativeChatTurnFooter = {
  ending: NativeChatTurnEnding
  /** Set only when the ending offers Copy and a row is placed as the answer. */
  copyText: string | null
}

export type MobileNativeChatTurnPlans = {
  /** Where each drawn row of a turn sits, by row index. */
  places: ReadonlyMap<number, NativeChatTurnPlace>
  /** Rail rows the fold hides, including the later members of a hidden work run. */
  foldedRows: ReadonlySet<number>
  /** The first rail row of a foldable earlier turn: it draws that turn's stub. */
  stubs: ReadonlyMap<number, { turnKey: string; label: string }>
  /** Each settled turn's footer, under the turn's last drawn row. */
  footers: ReadonlyMap<number, MobileNativeChatTurnFooter>
  /** The running turn's footer, which draws after the live line rather than on a row. */
  liveFooter: (MobileNativeChatTurnFooter & { turnKey: string }) | null
}

const NO_TURN_PLANS: MobileNativeChatTurnPlans = {
  places: new Map(),
  foldedRows: new Set(),
  stubs: new Map(),
  footers: new Map(),
  liveFooter: null
}

const COPY_ENDINGS: ReadonlySet<NativeChatTurnEnding> = new Set([
  'answer',
  'stopped',
  'interrupted'
])

type TurnEntry = {
  rowIndex: number
  kind: NativeChatTurnRowKind
  durationMs?: number
  answerText?: string
}

function thoughtDurationMs(message: NativeChatMessage): number | undefined {
  return message.completedAt !== undefined && message.timestamp !== null
    ? Math.max(0, message.completedAt - message.timestamp)
    : undefined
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

function mobileNativeChatTurnPlans({
  rows,
  turnKeys,
  receipts,
  completedByTurn,
  runningTurnKey,
  isWorking,
  promptPending,
  expandedTurnKeys,
  liveReasoningId,
  workRuns,
  openMarkers
}: TranscriptRows & {
  openMarkers: ReadonlySet<string>
  completedByTurn: Readonly<Record<string, NativeChatTurnStatus>>
  runningTurnKey: string | undefined
  isWorking: boolean
  promptPending: boolean
  expandedTurnKeys: ReadonlySet<string>
  liveReasoningId: string | undefined
  workRuns: MobileNativeChatWorkRuns
}): MobileNativeChatTurnPlans {
  const turns = new Map<
    string,
    { entries: TurnEntry[]; lastRow: number; joinedRuns: { row: number; head: number }[] }
  >()
  let runHead = -1
  for (const [index, message] of rows.entries()) {
    const turnKey = turnKeys[index]
    if (turnKey === undefined) {
      continue
    }
    const hasReceipt = receipts?.has(message.id) === true
    const turn = turns.get(turnKey) ?? { entries: [], lastRow: index, joinedRuns: [] }
    turns.set(turnKey, turn)
    if (message.role === 'user') {
      turn.lastRow = index
      continue
    }
    if (workRuns.joined.has(index)) {
      turn.lastRow = index
      turn.joinedRuns.push({ row: index, head: runHead })
      continue
    }
    const run = workRuns.heads.get(index)
    if (run) {
      runHead = index
      for (const member of run) {
        if (member.role === 'reasoning') {
          turn.entries.push({
            rowIndex: index,
            kind: 'reasoning',
            durationMs: thoughtDurationMs(member)
          })
        }
      }
      turn.entries.push({ rowIndex: index, kind: 'work' })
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
      rowIndex: index,
      kind,
      ...(kind === 'reasoning' ? { durationMs: thoughtDurationMs(message) } : {}),
      ...(kind === 'prose' ? { answerText: nativeChatMessagePlainText(message) } : {})
    })
  }

  const latestTurnKey = turnKeys.findLast((turnKey) => turnKey !== undefined)
  const places = new Map<number, NativeChatTurnPlace>()
  const foldedRows = new Set<number>()
  const stubs = new Map<number, { turnKey: string; label: string }>()
  const footers = new Map<number, MobileNativeChatTurnFooter>()
  let liveFooter: MobileNativeChatTurnPlans['liveFooter'] = null
  for (const [turnKey, { entries, lastRow, joinedRuns }] of turns) {
    const isLatest = turnKey === latestTurnKey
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
        isLatest,
        sessionWorking: isWorking
      })
    })
    const folded = nativeChatTurnFolded({
      layout,
      isLatest,
      expanded: expandedTurnKeys.has(turnKey)
    })
    let firstRailRow: number | undefined
    for (const [index, entry] of entries.entries()) {
      const place = layout.places[index]
      if (place === undefined) {
        continue
      }
      // A run's entries share its first row, whose place is the run's.
      places.set(entry.rowIndex, place)
      if (place === 'rail') {
        firstRailRow ??= entry.rowIndex
        if (folded) {
          foldedRows.add(entry.rowIndex)
        }
      }
    }
    for (const { row, head } of joinedRuns) {
      if (foldedRows.has(head)) {
        foldedRows.add(row)
      }
    }
    if (layout.foldable && !isLatest && firstRailRow !== undefined) {
      stubs.set(firstRailRow, { turnKey, label: nativeChatTurnStubLabel(layout.stub) })
    }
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
  return { places, foldedRows, stubs, footers, liveFooter }
}

/** How the structured lane's rows draw: each turn's rail, cards, answer and fold, the live
 *  frontier, and the work runs. The bridge lane has no turns, so none of it applies there. */
export function useMobileNativeChatTranscriptRows({
  enabled,
  rows,
  turnKeys,
  receipts,
  completedByTurn,
  runningTurnKey,
  isWorking,
  promptPending,
  expandedTurnKeys,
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
  expandedTurnKeys: ReadonlySet<string>
  liveReasoningId: string | undefined
}): {
  turnPlans: MobileNativeChatTurnPlans
  trailingRunIndex: number
  workRuns: MobileNativeChatWorkRuns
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
  const workRuns = useMemo(
    () =>
      enabled
        ? mobileNativeChatWorkRuns({ rows, turnKeys, receipts, liveReasoningId })
        : NO_WORK_RUNS,
    [enabled, liveReasoningId, receipts, rows, turnKeys]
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
            expandedTurnKeys,
            liveReasoningId,
            workRuns,
            openMarkers
          })
        : NO_TURN_PLANS,
    [
      completedByTurn,
      enabled,
      expandedTurnKeys,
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
  return { turnPlans, trailingRunIndex, workRuns }
}
