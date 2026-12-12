// What a work run holds, as both clients describe it to the shared run rules. Each client turns
// its own rows into these steps; the summary, duration and disclosure rules read nothing else.

import {
  agentJournalToolCallLifecycle,
  isUnverifiedEndAgentJournalToolCall
} from './agent-journal-tool-call-lifecycle'
import type {
  AgentJournalToolCallEnding,
  AgentJournalToolCallState,
  AgentJournalPromptOption,
  AgentJournalResolution
} from './agent-session-journal-types'
import type { NativeChatToolTiming } from './native-chat-tool-identity'

/** How a call ended, as a step shows it. `unverifiable`: its owner stopped reporting and nothing
 *  proves how it ended. */
export type NativeChatWorkRunToolOutcome =
  | 'running'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'unverifiable'

/** `cancelled`: the prompt was withdrawn without an answer, which says nothing about allow or
 *  deny. */
export type NativeChatApprovalDecision = 'allowed' | 'denied' | 'cancelled' | 'other'

export type NativeChatWorkRunStep =
  | {
      key: string
      kind: 'thought'
      /** Host clock when the thought was first seen. */
      observedAt?: number
      /** Host clock when it was seen to end; absent when no end was seen. */
      completedAt?: number
      running: boolean
    }
  | {
      key: string
      kind: 'tool'
      name: string
      input: unknown
      observedAt?: number
      timing?: NativeChatToolTiming
      /** The provider's own measurement, preferred over the host interval for the step's time. */
      durationMs?: number
      outcome: NativeChatWorkRunToolOutcome
      /** Only when the provider supplied one. */
      exitCode?: number
      /** The call's result says it failed. */
      resultError?: boolean
      /** The test run the call made reported failures, whatever its exit code. */
      testFailed?: boolean
      /** How many tests failed, when the host counted them. */
      failedTests?: number
    }
  | { key: string; kind: 'skill'; observedAt?: number }
  | {
      key: string
      kind: 'approval'
      observedAt?: number
      /** Host clock when the prompt was answered. */
      resolvedAt?: number
      decision: NativeChatApprovalDecision
    }

/** A call's outcome from its journal lifecycle. A call still running in a turn that ended never
 *  finished, so it reads as interrupted; a lane that reports no lifecycle reads as completed. */
export function nativeChatWorkRunToolOutcome(
  call: { state?: AgentJournalToolCallState; endedAs?: AgentJournalToolCallEnding },
  turnEnded: boolean
): NativeChatWorkRunToolOutcome {
  if (isUnverifiedEndAgentJournalToolCall(call)) {
    return 'unverifiable'
  }
  const lifecycle = agentJournalToolCallLifecycle(call) ?? 'completed'
  return lifecycle === 'running' && turnEnded ? 'interrupted' : lifecycle
}

/** The verdict the host derived from a test command's output, as a `test-result` row states it. */
export type NativeChatTestVerdict = {
  state: 'running' | 'passed' | 'failed'
  failed?: number
}

/** A call step's fields from the test result the host derived from that call. A failed verdict
 *  marks the step failed even when the command exited 0, as `pytest || true` does. */
export function nativeChatWorkRunTestVerdict(verdict: NativeChatTestVerdict | undefined): {
  testFailed?: boolean
  failedTests?: number
} {
  if (verdict?.state !== 'failed') {
    return {}
  }
  return {
    testFailed: true,
    ...(verdict.failed === undefined ? {} : { failedTests: verdict.failed })
  }
}

/** A step the reader must always see: a failed, interrupted or unverifiable call, an explicit
 *  error result, a nonzero exit code or a failed test verdict. */
export function nativeChatWorkRunStepFailed(step: NativeChatWorkRunStep): boolean {
  if (step.kind !== 'tool') {
    return false
  }
  return (
    step.outcome === 'failed' ||
    step.outcome === 'interrupted' ||
    step.outcome === 'unverifiable' ||
    step.resultError === true ||
    step.testFailed === true ||
    (step.exitCode !== undefined && step.exitCode !== 0)
  )
}

export function nativeChatWorkRunStepRunning(step: NativeChatWorkRunStep): boolean {
  return (
    (step.kind === 'thought' && step.running) ||
    (step.kind === 'tool' && step.outcome === 'running')
  )
}

/** Which way an answered approval went, from the chosen option's intent. Never inferred from a
 *  cancellation: a cancelled prompt reads as `cancelled` and a pending one as `other`. */
export function nativeChatApprovalDecision(body: {
  options: readonly AgentJournalPromptOption[]
  resolution: AgentJournalResolution
}): NativeChatApprovalDecision {
  if (body.resolution.state === 'cancelled') {
    return 'cancelled'
  }
  if (body.resolution.state !== 'resolved') {
    return 'other'
  }
  const chosen = body.options.find((option) => option.id === body.resolution.selectedOptionId)
  const intent = chosen?.intent?.toLowerCase() ?? chosen?.id.toLowerCase() ?? ''
  if (intent.startsWith('allow') || intent.startsWith('approve') || intent === 'accept') {
    return 'allowed'
  }
  if (intent.startsWith('reject') || intent.startsWith('deny') || intent === 'decline') {
    return 'denied'
  }
  return 'other'
}

/** The last two lines of a thought still being thought, for a live run's tail. */
export function nativeChatThoughtTail(text: string, lines = 2): string {
  return text
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '')
    .slice(-lines)
    .join('\n')
}
