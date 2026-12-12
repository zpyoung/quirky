// How the structured lane's rows draw, from the planner desktop shares: which stretches of calls
// and thoughts draw as one work run, where a time stamp sits, and how each turn's footer reads.
// Each row is split into its ordered parts (prose blocks, then calls) before planning, and the
// plan maps back onto the rows the list draws.

import { useMemo } from 'react'
import type { NativeChatResolvedPrompt } from '../../../src/shared/native-chat-resolution-receipt'
import {
  nativeChatRowRendersProse,
  nativeChatRowSpeaksOrActs
} from '../../../src/shared/native-chat-trailing-run'
import {
  planNativeChatTranscript,
  type NativeChatTranscriptEntry
} from '../../../src/shared/native-chat-transcript-plan'
import type { NativeChatWorkRunStep } from '../../../src/shared/native-chat-work-run-steps'
import type { NativeChatTimeStamp } from '../../../src/shared/native-chat-transcript-stamps'
import type { NativeChatTurnStatus } from './use-mobile-native-chat-turn-status'
import type { NativeChatBlock, NativeChatMessage } from '../../../src/shared/native-chat-types'
import type { NativeChatTurnJournal } from '../../../src/shared/native-chat-turn-membership'
import { selectStructuredAgentTurnTimings } from '../../../src/shared/structured-agent-session-turn-timing'
import { mobileNativeChatTranscriptRowEntries } from './mobile-native-chat-transcript-row-entries'
import type {
  MobileNativeChatRunPlan,
  MobileNativeChatTranscriptPlan,
  MobileNativeChatWorkRuns
} from './mobile-native-chat-transcript-row-entries'

import {
  mobileNativeChatTurnPlans,
  type MobileNativeChatTurnPlans
} from './mobile-native-chat-turn-plans'
export type {
  MobileNativeChatTurnFooter,
  MobileNativeChatTurnPlans
} from './mobile-native-chat-turn-plans'
export type TranscriptRows = {
  rows: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  receipts: ReadonlyMap<string, NativeChatResolvedPrompt> | null | undefined
}

export type {
  MobileNativeChatRunPlan,
  MobileNativeChatTranscriptPlan,
  MobileNativeChatWorkRuns
} from './mobile-native-chat-transcript-row-entries'

/** The shared plan over the phone's rows, mapped back to row indexes: a run draws at its
 *  first member row, so a thought or skill row that opens it heads it and keeps its owner
 *  when later calls join the run. */
function mobileNativeChatTranscriptPlan({
  rows,
  turnKeys,
  receipts,
  completedByTurn,
  liveReasoningId,
  scopeKey,
  skillUseIds,
  hiddenTaskRows,
  turnJournal,
  foldedTestResults
}: TranscriptRows & {
  completedByTurn: Readonly<Record<string, NativeChatTurnStatus>>
  liveReasoningId: string | undefined
  scopeKey: string
  skillUseIds: ReadonlySet<string>
  hiddenTaskRows: ReadonlySet<string>
  turnJournal: NativeChatTurnJournal | null | undefined
  foldedTestResults: ReadonlySet<string>
}): MobileNativeChatTranscriptPlan {
  const rowOf = new Map<string, number>()
  const entries: NativeChatTranscriptEntry[] = []
  const turnStarts = new Map<string, number | null>()
  const ended = new Map<string, number>()
  const steps = new Map<string, NativeChatWorkRunStep>()
  const blockSteps = new Map<NativeChatBlock, string>()
  // A turn's last run is bounded by its exact host-recorded completion, never by a
  // whole-seconds count re-multiplied: that shortfall can reverse the boundary.
  if (turnJournal) {
    for (const [turnKey, timing] of selectStructuredAgentTurnTimings(
      turnJournal.items,
      turnJournal.submissions
    )) {
      if (timing?.completedAt !== undefined) {
        ended.set(turnKey, timing.completedAt)
      }
    }
  }
  for (const [index, message] of rows.entries()) {
    const turnKey = turnKeys[index] ?? ''
    const status = completedByTurn[turnKey]
    if (!turnStarts.has(turnKey) || turnStarts.get(turnKey) === null) {
      turnStarts.set(turnKey, status?.startedAt ?? message.timestamp)
    }
    const receipt = receipts?.get(message.id)
    for (const entry of mobileNativeChatTranscriptRowEntries(message, {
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
    const headKey = row.stepKeys[0]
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

const NO_TURN_PLANS: MobileNativeChatTurnPlans = {
  footers: new Map(),
  liveFooter: null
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
  turnJournal = null,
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
  /** The journal placing each row in its turn; its turn records bound each turn's last run. */
  turnJournal?: NativeChatTurnJournal | null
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
            turnJournal,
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
      turnJournal,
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
