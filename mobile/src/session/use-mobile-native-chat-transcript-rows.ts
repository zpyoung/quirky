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
  nativeChatLegacyTranscriptKey,
  nativeChatProducerKey,
  nativeChatTranscriptKey,
  planNativeChatTranscript,
  type NativeChatTranscriptEntry
} from '../../../src/shared/native-chat-transcript-plan'
import { agentJournalItemSubagentId } from '../../../src/shared/agent-session-journal-producer'
import { nativeChatBlockSource } from '../../../src/shared/native-chat-work-run-sources'
import { nativeChatWorkRunBlockSteps } from '../../../src/shared/native-chat-work-run-block-steps'
import {
  nativeChatApprovalDecision,
  type NativeChatWorkRunStep
} from '../../../src/shared/native-chat-work-run-steps'
import type { NativeChatTimeStamp } from '../../../src/shared/native-chat-transcript-stamps'
import { nativeChatMessagePlainText } from './mobile-native-chat-message-plain-text'
import type { NativeChatTurnStatus } from './use-mobile-native-chat-turn-status'
import {
  isToolCallBlock,
  type NativeChatBlock,
  type NativeChatMessage
} from '../../../src/shared/native-chat-types'
import { nativeChatWorkRunMember } from '../../../src/shared/native-chat-work-run'

type TranscriptRows = {
  rows: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  receipts: ReadonlyMap<string, NativeChatResolvedPrompt> | null | undefined
}

/** What one work run draws: its steps, and where each came from among its rows. */
export type MobileNativeChatRunPlan = {
  stepKeys: readonly string[]
  steps: readonly NativeChatWorkRunStep[]
  /** Each call block's step key, and its paired result's, so a folded run draws only its shown
   *  steps. */
  blockSteps: ReadonlyMap<NativeChatBlock, string>
  /** The step key of each member row drawn beside the calls (a thought, a skill use, an
   *  approval's receipt), by row id. */
  rowSteps: ReadonlyMap<string, string>
  /** The recorded time of what closed the run, when known. */
  boundaryAt?: number
}

export type MobileNativeChatWorkRuns = {
  /** Each run's drawing row, its first row with calls, with every member in order. */
  heads: ReadonlyMap<number, readonly NativeChatMessage[]>
  /** The other members, which the drawing row draws, and test results their call's step shows. */
  joined: ReadonlySet<number>
  /** Each run's steps, by its drawing row. */
  plans: ReadonlyMap<number, MobileNativeChatRunPlan>
}

/** What the shared plan decides for the phone's rows. */
export type MobileNativeChatTranscriptPlan = {
  workRuns: MobileNativeChatWorkRuns
  /** The time stamp drawn above a row, by row index. */
  stamps: ReadonlyMap<number, NativeChatTimeStamp>
}

type PlanContext = {
  turnKey: string
  /** The chat's identity for step keys: host, workspace and session. */
  scopeKey: string
  hasReceipt: boolean
  receipt: NativeChatResolvedPrompt | undefined
  isSkillUse: boolean
  /** A row holding only tasks that a card drawn on another row lists. */
  hiddenTaskRow: boolean
  /** A test result whose call's step shows the same output. */
  foldedTestResult: boolean
  turnEnded: boolean
  liveReasoningId: string | undefined
  steps: Map<string, NativeChatWorkRunStep>
  blockSteps: Map<NativeChatBlock, string>
}

/** A row as the planner reads it: its prose blocks as bubbles, then its calls as steps, each call
 *  keyed by the journal item it came from. A row whose calls keep their own row (an ask, a
 *  roster) is one card after its prose. A skill use and an answered approval are steps. */
function rowEntries(message: NativeChatMessage, context: PlanContext): NativeChatTranscriptEntry[] {
  const { turnKey } = context
  const observedAt = message.timestamp === null ? {} : { observedAt: message.timestamp }
  const producerKey =
    message.role === 'user'
      ? NATIVE_CHAT_OWNER_PRODUCER
      : nativeChatProducerKey(agentJournalItemSubagentId(message))
  const at = (part: string | number | undefined, kind: NativeChatTranscriptEntry['kind']) => ({
    key: nativeChatLegacyTranscriptKey(message.id, part),
    turnKey,
    producerKey,
    kind,
    ...observedAt
  })
  if (context.receipt?.kind === 'approval' && context.receipt.resolution.state !== 'pending') {
    const entry = { ...at(undefined, 'approval'), answered: true }
    const { resolvedAt } = context.receipt.resolution
    context.steps.set(entry.key, {
      key: entry.key,
      kind: 'approval',
      decision: nativeChatApprovalDecision(context.receipt),
      ...observedAt,
      ...(resolvedAt === null ? {} : { resolvedAt })
    })
    return [entry]
  }
  if (context.receipt) {
    // an open prompt waits above the composer; an answered question is its own bubble
    return [
      {
        ...at(undefined, context.receipt.kind),
        answered: context.receipt.resolution.state !== 'pending'
      }
    ]
  }
  if (context.hasReceipt || context.hiddenTaskRow) {
    return [at(undefined, context.hiddenTaskRow ? 'invisible' : 'card')]
  }
  if (context.foldedTestResult) {
    return [at(undefined, 'invisible')]
  }
  if (message.role === 'user') {
    return [at(undefined, 'prose')]
  }
  if (message.role === 'system') {
    if (context.isSkillUse) {
      const entry = at(undefined, 'skill')
      context.steps.set(entry.key, { key: entry.key, kind: 'skill', ...observedAt })
      return [entry]
    }
    return [at(undefined, 'card')]
  }
  const content = deriveNativeChatRowContent(message.blocks)
  if (message.role === 'reasoning') {
    // the live line owns the open thought, so it neither joins nor ends a run here
    const draws = message.id !== context.liveReasoningId && content.markdown.trim().length > 0
    const entry = at(undefined, draws ? 'thought' : 'invisible')
    if (draws) {
      context.steps.set(entry.key, {
        key: entry.key,
        kind: 'thought',
        running: message.state === 'running' && !context.turnEnded,
        ...observedAt,
        ...(message.completedAt === undefined ? {} : { completedAt: message.completedAt })
      })
    }
    return [entry]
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
  const { steps, blockSteps } = nativeChatWorkRunBlockSteps(message.blocks, {
    turnEnded: context.turnEnded,
    observedAt: message.timestamp,
    keyOf: (block, index) => {
      const source = nativeChatBlockSource(block)
      return source
        ? nativeChatTranscriptKey({
            sessionId: context.scopeKey,
            epoch: null,
            turnKey,
            producerKey,
            itemId: source.itemId,
            part: source.part
          })
        : nativeChatLegacyTranscriptKey(
            message.id,
            isToolCallBlock(block) ? (block.callId ?? `tool:${index}`) : `tool:${index}`
          )
    }
  })
  for (const [block, key] of blockSteps) {
    context.blockSteps.set(block, key)
  }
  const calls: NativeChatTranscriptEntry[] = steps.map((step) => ({
    key: step.key,
    turnKey,
    producerKey,
    kind: 'tool',
    ...(step.observedAt === undefined ? {} : { observedAt: step.observedAt })
  }))
  for (const step of steps) {
    context.steps.set(step.key, step)
  }
  return [...prose, ...calls]
}

/** A turn's verified end on the host's clock, from the host's own record of it. */
function turnEndedAt(status: NativeChatTurnStatus | undefined): number | undefined {
  if (
    !status ||
    status.verdict === undefined ||
    status.verdict === 'unconfirmed' ||
    status.startedAt === null ||
    status.workedSeconds === null
  ) {
    return undefined
  }
  return status.startedAt + status.workedSeconds * 1000
}

/** The shared plan over the phone's rows, mapped back to row indexes: a run draws at its first
 *  row with calls, and a run with no call leaves each of its rows to draw on its own. */
function mobileNativeChatTranscriptPlan({
  rows,
  turnKeys,
  receipts,
  completedByTurn,
  liveReasoningId,
  scopeKey,
  skillUseIds,
  hiddenTaskRows,
  foldedTestResults
}: TranscriptRows & {
  completedByTurn: Readonly<Record<string, NativeChatTurnStatus>>
  liveReasoningId: string | undefined
  scopeKey: string
  skillUseIds: ReadonlySet<string>
  hiddenTaskRows: ReadonlySet<string>
  foldedTestResults: ReadonlySet<string>
}): MobileNativeChatTranscriptPlan {
  const rowOf = new Map<string, number>()
  const entries: NativeChatTranscriptEntry[] = []
  const turnStarts = new Map<string, number | null>()
  const ended = new Map<string, number>()
  const steps = new Map<string, NativeChatWorkRunStep>()
  const blockSteps = new Map<NativeChatBlock, string>()
  for (const [index, message] of rows.entries()) {
    const turnKey = turnKeys[index] ?? ''
    const status = completedByTurn[turnKey]
    if (!turnStarts.has(turnKey) || turnStarts.get(turnKey) === null) {
      turnStarts.set(turnKey, status?.startedAt ?? message.timestamp)
    }
    const endedAt = turnEndedAt(status)
    if (endedAt !== undefined) {
      ended.set(turnKey, endedAt)
    }
    const receipt = receipts?.get(message.id)
    for (const entry of rowEntries(message, {
      turnKey,
      scopeKey,
      hasReceipt: receipt !== undefined,
      receipt,
      isSkillUse: skillUseIds.has(message.id),
      hiddenTaskRow: hiddenTaskRows.has(message.id),
      foldedTestResult: foldedTestResults.has(message.id),
      turnEnded: status?.workedSeconds !== undefined && status.workedSeconds !== null,
      liveReasoningId,
      steps,
      blockSteps
    })) {
      rowOf.set(entry.key, index)
      entries.push(entry)
    }
  }
  const planned = planNativeChatTranscript(entries, {
    turnStarts: [...turnStarts].map(([turnKey, at]) => ({ turnKey, at })),
    turnEndedAt: ended
  })
  const heads = new Map<number, readonly NativeChatMessage[]>()
  const plans = new Map<number, MobileNativeChatRunPlan>()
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
    if (row.kind !== 'run') {
      continue
    }
    const headKey = row.stepKeys.find((key) => kinds.get(key) === 'tool')
    const head = headKey === undefined ? undefined : rowOf.get(headKey)
    if (head === undefined) {
      continue
    }
    const members = [...new Set(row.stepKeys.flatMap((key) => rowOf.get(key) ?? []))]
    const prior = plans.get(head)
    const priorMembers = heads.get(head) ?? []
    heads.set(head, [
      ...priorMembers,
      ...members
        .filter((index) => index !== head || priorMembers.length === 0)
        .flatMap((index) => rows[index] ?? [])
    ])
    const rowSteps = new Map(prior?.rowSteps ?? [])
    const runBlockSteps = new Map(prior?.blockSteps ?? [])
    for (const key of row.stepKeys) {
      const index = rowOf.get(key)
      const member = index === undefined ? undefined : rows[index]
      if (!member) {
        continue
      }
      if (kinds.get(key) === 'tool') {
        for (const block of member.blocks) {
          if (blockSteps.get(block) === key) {
            runBlockSteps.set(block, key)
          }
        }
      } else {
        rowSteps.set(member.id, key)
      }
    }
    plans.set(head, {
      stepKeys: [...(prior?.stepKeys ?? []), ...row.stepKeys],
      steps: [...(prior?.steps ?? []), ...row.stepKeys.flatMap((key) => steps.get(key) ?? [])],
      blockSteps: runBlockSteps,
      rowSteps,
      ...(row.boundaryAt === undefined ? {} : { boundaryAt: row.boundaryAt })
    })
    for (const index of members) {
      if (index !== head) {
        joined.add(index)
      }
    }
  }
  for (const [index, message] of rows.entries()) {
    if (foldedTestResults.has(message.id)) {
      joined.add(index)
    }
  }
  return { workRuns: { heads, joined, plans }, stamps }
}

const NO_RECEIPTS: ReadonlyMap<string, NativeChatResolvedPrompt> = new Map()
const NO_PLAN: MobileNativeChatTranscriptPlan = {
  workRuns: { heads: new Map(), joined: new Set(), plans: new Map() },
  stamps: new Map()
}
const NO_SKILL_USES: ReadonlySet<string> = new Set()
const NO_HIDDEN_ROWS: ReadonlySet<string> = new Set()
const NO_FOLDED_TEST_RESULTS: ReadonlySet<string> = new Set()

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
  openMarkers,
  scopeKey = '',
  skillUseIds = NO_SKILL_USES,
  hiddenTaskRows = NO_HIDDEN_ROWS,
  foldedTestResults = NO_FOLDED_TEST_RESULTS
}: TranscriptRows & {
  enabled: boolean
  /** Rows holding only tasks whose card draws on another row: they draw nothing. */
  hiddenTaskRows?: ReadonlySet<string>
  /** Test results whose call's step shows the same output, by row id: they draw nothing and
   *  never split the run around that step. */
  foldedTestResults?: ReadonlySet<string>
  /** The chat's identity, which scopes its step keys. */
  scopeKey?: string
  /** Rows that record a skill running, by row id: steps of the run around them. */
  skillUseIds?: ReadonlySet<string>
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
        ? rows.findLastIndex(
            (row) =>
              !foldedTestResults.has(row.id) &&
              nativeChatRowSpeaksOrActs(
                row,
                nativeChatRowRendersProse(row),
                receipts ?? NO_RECEIPTS
              )
          )
        : -1,
    [enabled, foldedTestResults, receipts, rows]
  )
  const { workRuns, stamps } = useMemo(
    () =>
      enabled
        ? mobileNativeChatTranscriptPlan({
            rows,
            turnKeys,
            receipts,
            completedByTurn,
            liveReasoningId,
            scopeKey,
            skillUseIds,
            hiddenTaskRows,
            foldedTestResults
          })
        : NO_PLAN,
    [
      completedByTurn,
      enabled,
      foldedTestResults,
      hiddenTaskRows,
      liveReasoningId,
      receipts,
      rows,
      scopeKey,
      skillUseIds,
      turnKeys
    ]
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
            openMarkers,
            hiddenTaskRows
          })
        : NO_TURN_PLANS,
    [
      completedByTurn,
      enabled,
      hiddenTaskRows,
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
