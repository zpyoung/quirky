import { z } from 'zod'
import { isChatProviderAgent } from '../chat-provider'
import { PI_BOLT_AGENT_ID } from '../plugins/pi-bolt-agent-id'
import { OptionalFiniteNumber, OptionalString, requiredString } from './rpc-param-primitives'
import type { SetupDecision } from '../worktree/create-types'

/** The CLI-facing name of Quirky's canonical Pi-Bolt plugin agent. Its registered id
 *  (`PI_BOLT_AGENT_ID`) names the same agent; no other plugin agent id is canonical. */
export const PI_BOLT_WORKER_NAME = 'pi-bolt'

export function isCanonicalPiBoltAgent(value: unknown): boolean {
  return value === PI_BOLT_WORKER_NAME || value === PI_BOLT_AGENT_ID
}

/** The registered id for either spelling of canonical Pi-Bolt, or undefined for any other agent
 *  (stock Pi and third-party plugin agents included). */
export function canonicalPiBoltAgentId(value: unknown): string | undefined {
  return isCanonicalPiBoltAgent(value) ? PI_BOLT_AGENT_ID : undefined
}

/** Older Run homes send their default as `run`, with `orchestration_default` provenance. */
export function resolveWorkerSetupDecision(
  setup: SetupDecision | undefined,
  source?: 'explicit_request' | 'orchestration_default'
): SetupDecision {
  return source === 'orchestration_default' ? 'skip' : (setup ?? 'skip')
}

export const OptionalWorkerLaunchPreference = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => value === value.trim(), 'Surrounding whitespace is invalid')
  .optional()

export const WorkerStartParams = z
  .object({
    task: OptionalString,
    spec: OptionalString,
    taskTitle: OptionalString,
    deps: OptionalString,
    parent: OptionalString,
    on: OptionalString,
    run: OptionalString,
    from: requiredString('Missing --from'),
    worktree: OptionalString,
    name: OptionalString,
    repo: OptionalString,
    baseBranch: OptionalString,
    displayName: OptionalString,
    comment: OptionalString,
    setup: z.enum(['run', 'skip', 'inherit']).optional(),
    terminal: OptionalString,
    agent: OptionalString,
    /** The agent that runs a chat; valid only with `agent: 'chat'`. */
    engine: OptionalString,
    /** Set by the `agent: 'chat'` normalization; a worker is a terminal agent without it. */
    surface: z.literal('chat').optional(),
    model: OptionalWorkerLaunchPreference,
    effort: OptionalWorkerLaunchPreference,
    retryOf: OptionalString,
    timeoutMs: OptionalFiniteNumber,
    keepOpen: z.boolean().optional(),
    devMode: z.boolean().optional()
  })
  .superRefine((params, ctx) => {
    if (params.engine && !isChatProviderAgent(params.agent)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['engine'],
        message: '--engine is only valid with --agent chat'
      })
    }
    if (!params.task && !params.spec) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['task'],
        message: 'Missing --task or --spec'
      })
    }
    if (params.task && params.spec) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['spec'],
        message: '--task and --spec are mutually exclusive'
      })
    }
    // Why: --spec creates a new Task, so a retry link to a prior Dispatch could never resolve and
    // the refusal named a Task id the caller never supplied.
    if (params.retryOf && params.spec) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['retryOf'],
        message:
          '--retry-of needs --task <task_id> naming the failed Task; --spec creates a new one'
      })
    }
  })
  // Same normalization as `agent.launch`: both forms of a chat worker read as an engine plus
  // `surface: 'chat'`; a chat with no engine keeps `agent: 'chat'` for the host to resolve.
  // Canonical Pi-Bolt is a direct chat-only agent under either spelling, so naming it directly
  // (or as a chat's engine) reads as the registered id plus `surface: 'chat'` — never a terminal.
  .transform(({ engine, ...params }) => {
    if (isChatProviderAgent(params.agent)) {
      const agent = engine ? (canonicalPiBoltAgentId(engine) ?? engine) : params.agent
      return { ...params, agent, surface: 'chat' as const }
    }
    const piBoltAgent = canonicalPiBoltAgentId(params.agent)
    return piBoltAgent ? { ...params, agent: piBoltAgent, surface: 'chat' as const } : params
  })
