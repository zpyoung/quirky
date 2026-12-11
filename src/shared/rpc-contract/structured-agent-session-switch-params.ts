// `agentSession.switchHarness`: move a chat to another harness in place. Its own file because every
// existing `agentSession.*` schema is strict, so an older host would refuse these fields on one.

import { z } from 'zod'
import { isAgentSessionOptions } from '../agent-session-persisted-options'
import { MAX_AGENT_SESSION_HANDOFF_TEXT_CHARS } from '../agent-session-segment'
import { Identifier, MutationEnvelope, StructuredAgent } from './structured-agent-session-params'

export const AGENT_SESSION_SWITCH_HARNESS_METHOD = 'agentSession.switchHarness' as const

const SwitchOptions = z.record(z.string(), z.string()).refine(isAgentSessionOptions)

export const AgentSessionSwitchHarnessParams = z
  .object({
    envelope: MutationEnvelope,
    agent: StructuredAgent,
    /** Model and effort picked; omitted means the remembered ones, else the catalog default. */
    options: SwitchOptions.optional(),
    /** `none` refuses while anything runs. */
    interrupt: z.enum(['none', 'stop-turn-and-background']),
    /** False refuses while a prompt is pending. */
    carryPrompts: z.boolean()
  })
  .strict()
export type AgentSessionSwitchHarnessParams = z.infer<typeof AgentSessionSwitchHarnessParams>

const SwitchCarriedPrompt = z
  .object({
    kind: z.enum(['approval', 'question']),
    fromAgent: StructuredAgent,
    text: z.string().max(MAX_AGENT_SESSION_HANDOFF_TEXT_CHARS)
  })
  .strict()

export const AgentSessionSwitchBackgroundSummary = z
  .object({
    kind: z.enum(['subagent', 'shell', 'task']),
    label: z.string()
  })
  .strict()
export type AgentSessionSwitchBackgroundSummary = z.infer<
  typeof AgentSessionSwitchBackgroundSummary
>

export const AGENT_SESSION_SWITCH_REFUSED_REASONS = [
  'same-agent',
  'agent-unavailable',
  'not-signed-in',
  'not-installed',
  'session-not-found',
  'unsupported',
  'rewind-in-progress',
  'start-failed'
] as const

export const AgentSessionSwitchHarnessResult = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('switched'),
      segmentId: Identifier('Invalid segment id'),
      resumed: z.boolean(),
      permission: z.object({ from: z.string(), to: z.string() }).strict().nullable(),
      switchItemId: Identifier('Invalid item id')
    })
    .strict(),
  z
    .object({
      status: z.literal('busy'),
      turnRunning: z.boolean(),
      background: z.array(AgentSessionSwitchBackgroundSummary),
      pendingPrompts: z.array(SwitchCarriedPrompt)
    })
    .strict(),
  z
    .object({
      status: z.literal('refused'),
      reason: z.enum(AGENT_SESSION_SWITCH_REFUSED_REASONS),
      detail: z.string().optional()
    })
    .strict()
])
export type AgentSessionSwitchHarnessResult = z.infer<typeof AgentSessionSwitchHarnessResult>
