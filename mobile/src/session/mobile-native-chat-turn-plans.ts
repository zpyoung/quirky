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
import { nativeChatMessagePlainText } from './mobile-native-chat-message-plain-text'
import type { NativeChatTurnStatus } from './use-mobile-native-chat-turn-status'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import type {
  TranscriptRows,
  MobileNativeChatWorkRuns
} from './use-mobile-native-chat-transcript-rows'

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
export function mobileNativeChatTurnPlans({
  rows,
  turnKeys,
  receipts,
  completedByTurn,
  runningTurnKey,
  isWorking,
  promptPending,
  liveReasoningId,
  workRuns,
  openMarkers,
  hiddenTaskRows
}: TranscriptRows & {
  openMarkers: ReadonlySet<string>
  hiddenTaskRows: ReadonlySet<string>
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
    const receipt = receipts?.get(message.id)
    const hasReceipt = receipt !== undefined
    const turn = turns.get(turnKey) ?? { entries: [], lastRow: index }
    turns.set(turnKey, turn)
    if (receipt?.resolution.state === 'pending' || hiddenTaskRows.has(message.id)) {
      continue
    }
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
