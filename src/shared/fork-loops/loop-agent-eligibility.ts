import { z } from 'zod'
import { checkAgentLaunchModelPreferences } from '../agent-launch-model-preferences'
import type { TuiAgent } from '../tui-agent'
import { MAIN_MEMBER_ID, type LoopAgentBinding } from './loop-agent-plan'
import { permissionProblem } from './loop-agent-permission'

export const AgentIneligibleReasonSchema = z.enum([
  'not-installed',
  'install-unknown',
  'turned-off',
  'model-not-accepted',
  'effort-not-accepted',
  'more-permissions',
  'permissions-unknown',
  'cost-unmeasured',
  'usage-limit',
  'failed-to-start'
])
export type AgentIneligibleReason = z.infer<typeof AgentIneligibleReasonSchema>
type ModelProblem = Extract<AgentIneligibleReason, 'model-not-accepted' | 'effort-not-accepted'>

/** `model-not-confirmed`: the launch takes any name, so only a settled turn shows the model exists. */
export type AgentEligibilityNote = 'model-not-confirmed'

/** What the loop's own host knows about one member. */
export type AgentHostFacts = {
  /** Null when the host couldn't tell, which is not a no. */
  installed: boolean | null
  isEnabled: boolean
  modelProblem: ModelProblem | null
  /** A turn with this exact binding has settled on this host. */
  isModelConfirmed: boolean
  /** From `launchedPermission`; null when its mode has no name. */
  permission: string | null
  measuresCost: boolean
  usageLimit: { resetsAt: number | null } | null
  /** This exact binding didn't start since a person last resumed the loop. */
  failedToStart: boolean
}

export type PoolMemberEligibility =
  | { eligible: true; notes: AgentEligibilityNote[] }
  | { eligible: false; reasons: AgentIneligibleReason[] }

/** Whether the agent can be started on the model and effort a member names. */
export function memberModelProblem(
  { agent, model, effort }: LoopAgentBinding,
  host: { openCodeModelLaunchSupported: boolean }
): ModelProblem | null {
  const isRefused = (preferences: { model?: string; effort?: string }): boolean =>
    'refusal' in checkAgentLaunchModelPreferences({ agent, ...host, ...preferences })
  if (model !== undefined && isRefused({ model })) {
    return 'model-not-accepted'
  }
  return effort !== undefined && isRefused({ ...(model === undefined ? {} : { model }), effort })
    ? 'effort-not-accepted'
    : null
}

/** Whether a member may work on the loop now, with every reason it may not. */
export function poolMemberEligibility({
  member,
  main,
  hasCostCap,
  facts,
  now
}: {
  member: LoopAgentBinding & { id: string }
  main: { agent: TuiAgent; permission: string | null }
  hasCostCap: boolean
  facts: AgentHostFacts
  now: number
}): PoolMemberEligibility {
  const { installed, modelProblem, usageLimit } = facts
  const permission =
    member.id === MAIN_MEMBER_ID
      ? null
      : permissionProblem(main, {
          agent: member.agent,
          permission: facts.permission,
          chosen: member.permissionMode
        })
  const isAtLimit =
    usageLimit !== null && (usageLimit.resetsAt === null || usageLimit.resetsAt > now)
  const reasons: AgentIneligibleReason[] = [
    ...(installed === false ? (['not-installed'] as const) : []),
    ...(installed === null ? (['install-unknown'] as const) : []),
    ...(facts.isEnabled ? [] : (['turned-off'] as const)),
    ...(modelProblem ? [modelProblem] : []),
    ...(permission ? [permission] : []),
    ...(hasCostCap && !facts.measuresCost ? (['cost-unmeasured'] as const) : []),
    ...(isAtLimit ? (['usage-limit'] as const) : []),
    ...(facts.failedToStart ? (['failed-to-start'] as const) : [])
  ]
  return reasons.length > 0
    ? { eligible: false, reasons }
    : {
        eligible: true,
        notes: member.model !== undefined && !facts.isModelConfirmed ? ['model-not-confirmed'] : []
      }
}
