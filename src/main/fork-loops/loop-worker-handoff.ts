import type { LoopFinding } from '../../shared/fork-loops/loop-finding'
import type { LoopAgentSession, LoopSessionBinding } from './loop-agent-sessions'

/** What a new session is told beyond the normal prompt of a fresh one. */
export type LoopWorkerHandoffPort = {
  /** Asked before anything starts, so a refusal starts nothing. */
  prepare(input: {
    step: 'reset' | 'rotate'
    from: LoopAgentSession
    to: { member: string; binding: LoopSessionBinding }
    findings: readonly LoopFinding[]
  }): { ok: true; note: string[] } | { ok: false; reason: string }
}

/** A fresh session's prompt already holds the task, its status, the open findings and the notes. */
export const FRESH_SESSION_HANDOFF: LoopWorkerHandoffPort = {
  prepare: () => ({ ok: true, note: [] })
}
