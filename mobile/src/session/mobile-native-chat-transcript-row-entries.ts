// What one work run draws, and one row as the planner reads it: the run plan's types and the
// per-row entries the shared transcript plan maps back onto the phone's rows.

import type { NativeChatResolvedPrompt } from '../../../src/shared/native-chat-resolution-receipt'
import { deriveNativeChatRowContent } from '../../../src/shared/native-chat-row-content'
import {
  NATIVE_CHAT_OWNER_PRODUCER,
  nativeChatLegacyTranscriptKey,
  nativeChatProducerKey,
  nativeChatTranscriptKey,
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
import {
  isToolCallBlock,
  type NativeChatBlock,
  type NativeChatMessage
} from '../../../src/shared/native-chat-types'
import { nativeChatWorkRunMember } from '../../../src/shared/native-chat-work-run'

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
  /** Each run's drawing row: its first row with calls, or its first member when it has none. */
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

export type PlanContext = {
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
export function mobileNativeChatTranscriptRowEntries(
  message: NativeChatMessage,
  context: PlanContext
): NativeChatTranscriptEntry[] {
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
