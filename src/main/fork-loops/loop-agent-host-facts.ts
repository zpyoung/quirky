import {
  applyAgentLaunchPermissionArgs,
  launchSetupBypassesPermissions
} from '../../shared/agent-launch-picker-permissions'
import {
  resolveAgentStartupPlanInputs,
  type AgentStartupSettings
} from '../../shared/agent-startup-plan-inputs'
import {
  agentLaunchOverridesToSessionOptionValues,
  type AgentLaunchOverrides
} from '../../shared/fork-automation-launch-settings/agent-launch-overrides'
import {
  memberModelProblem,
  poolMemberEligibility,
  type AgentHostFacts
} from '../../shared/fork-loops/loop-agent-eligibility'
import {
  FULL_ACCESS,
  launchedPermission,
  memberLaunchOverrides
} from '../../shared/fork-loops/loop-agent-permission'
import {
  MAIN_MEMBER_ID,
  type LoopAgentBinding,
  type LoopAgentPlan
} from '../../shared/fork-loops/loop-agent-plan'
import type { LoopAgentMemberView } from '../../shared/fork-loops/loop-agent-report'
import { structuralValuesEqual } from '../../shared/structural-value-equality'
import type { TuiAgent } from '../../shared/tui-agent'
import { isTuiAgentEnabled } from '../../shared/tui-agent-selection'
import { detectAgentsOnHost, type AgentDetectionHost } from '../preflight/workspace-agent-detection'
import type { LoopAgentChangeStore } from './loop-agent-change-store'
import { sessionBindingOf, type LoopSessionBinding } from './loop-agent-sessions'
import type { StoredLoop } from './loop-database'
import type { LoopEvidenceTools } from './loop-driver-types'
import type { LoopStore } from './loop-store'
import { usageProviderFor } from './loop-usage'

/** What only the loop's own host can say about its agents. */
export type AgentHostSources = {
  /** Rejects when the host can't tell, which is not a no. */
  detectInstalled(worktreeId: string): Promise<readonly string[]>
  settings(): AgentStartupSettings & { disabledTuiAgents?: readonly TuiAgent[] }
  readUsageLimit: LoopEvidenceTools['readUsageLimit']
  acceptsOpenCodeModel(worktreeId: string, model: string): Promise<boolean>
}

export function createAgentHostSources({
  runtime,
  settings,
  readUsageLimit
}: Pick<AgentHostSources, 'settings' | 'readUsageLimit'> & {
  runtime: {
    resolveAgentDetectionHost(worktreeId: string): Promise<AgentDetectionHost>
    probeOrchestrationOpenCodeModelLaunchSupport(target: {
      worktree: string
      model: string
    }): Promise<boolean>
  }
}): AgentHostSources {
  return {
    settings,
    readUsageLimit,
    detectInstalled: async (worktreeId) =>
      // without the turned-off agents, one would count as not installed too
      detectAgentsOnHost(await runtime.resolveAgentDetectionHost(worktreeId), {
        agentCmdOverrides: settings().agentCmdOverrides
      }),
    acceptsOpenCodeModel: (worktreeId, model) =>
      runtime.probeOrchestrationOpenCodeModelLaunchSupport({ worktree: `id:${worktreeId}`, model })
  }
}

/** The arguments a launch really uses. Null when they can't be read, so the launch would fail too. */
function launchArguments(
  agent: TuiAgent,
  overrides: AgentLaunchOverrides | null,
  settings: AgentStartupSettings,
  isDetached: boolean
): string | null {
  try {
    const { agentArgs, sessionOptions } = resolveAgentStartupPlanInputs({
      agent,
      settings,
      platform: process.platform,
      isRemote: false,
      shell: 'posix',
      // a launch in a tab ignores the arguments saved with the loop
      ...(isDetached && overrides?.agentArgs !== undefined
        ? { agentArgs: overrides.agentArgs }
        : {}),
      sessionOptions: agentLaunchOverridesToSessionOptionValues(overrides)
    })
    const mode = sessionOptions?.permissionMode
    return mode === undefined
      ? (agentArgs ?? '')
      : applyAgentLaunchPermissionArgs(agent, mode, agentArgs ?? '')
  } catch {
    return null
  }
}

/** What the loop's own agent runs with, in whichever of its two ways it may do less. */
export function ownPermission(
  { agent, launchOverrides }: Pick<StoredLoop, 'agent' | 'launchOverrides'>,
  settings: AgentStartupSettings
): string | null {
  return permissionOf(agent, launchOverrides, settings, 'lower')
}

function permissionOf(
  agent: TuiAgent,
  overrides: AgentLaunchOverrides | null,
  settings: AgentStartupSettings,
  counts: 'lower' | 'higher'
): string | null {
  const attached = launchArguments(agent, overrides, settings, false)
  const detached = launchArguments(agent, overrides, settings, true)
  if (attached === null || detached === null) {
    return null
  }
  if (launchSetupBypassesPermissions(agent, settings)) {
    return FULL_ACCESS
  }
  // a chosen mode replaces what the other arguments say, which can hide it from a reader of them
  const chosen = overrides?.optionValues?.permissionMode
  return typeof chosen === 'string'
    ? chosen
    : launchedPermission(agent, { attached, detached }, counts)
}

type LoopAgentsRecord = {
  /** The bindings that had a turn settle in this loop. */
  confirmed: readonly LoopSessionBinding[]
  failed: readonly LoopSessionBinding[]
}

export function loopAgentsRecord(
  loopId: string,
  agents: Pick<LoopAgentChangeStore, 'sessions' | 'failedStarts'>,
  loops: Pick<LoopStore, 'listIterations'>
): LoopAgentsRecord {
  const worked = new Set(
    loops
      .listIterations(loopId)
      .filter(({ endReason }) => endReason === 'settled')
      .map(({ agentSession }) => agentSession)
  )
  return {
    confirmed: agents
      .sessions(loopId)
      .filter(({ seq }) => worked.has(seq))
      .map(({ binding }) => binding),
    failed: agents.failedStarts(loopId)
  }
}

/**
 * Everyone who may work on the loop, its own agent first, with every reason one may not. Asked when
 * the settings are shown, when they are saved, and right before each change.
 */
export async function loopAgentMembers(
  loop: Pick<StoredLoop, 'agent' | 'launchOverrides' | 'worktreeId' | 'config'>,
  plan: Pick<LoopAgentPlan, 'pool'>,
  sources: AgentHostSources,
  { record, now }: { record: LoopAgentsRecord | null; now: number }
): Promise<LoopAgentMemberView[]> {
  const settings = sources.settings()
  const installed = await sources.detectInstalled(loop.worktreeId).catch(() => null)
  const main = {
    agent: loop.agent,
    permission: ownPermission(loop, settings)
  }
  const isIn = (bindings: readonly LoopSessionBinding[] = [], binding: LoopSessionBinding) =>
    bindings.some((other) => structuralValuesEqual(other, binding))

  const view = async (
    member: LoopAgentBinding & { id: string },
    permission: string | null
  ): Promise<LoopAgentMemberView> => {
    const { id, agent, model, effort } = member
    const binding = sessionBindingOf(loop, id, { binding: member, permission })
    const openCodeModelLaunchSupported =
      id !== MAIN_MEMBER_ID &&
      agent === 'opencode' &&
      model !== undefined &&
      (await sources.acceptsOpenCodeModel(loop.worktreeId, model).catch(() => false))
    const limit = sources.readUsageLimit(agent)
    const facts: AgentHostFacts = {
      installed: installed && installed.includes(agent),
      isEnabled: isTuiAgentEnabled(agent, settings.disabledTuiAgents),
      // the loop already started its own agent this way
      modelProblem:
        id === MAIN_MEMBER_ID ? null : memberModelProblem(member, { openCodeModelLaunchSupported }),
      isModelConfirmed: isIn(record?.confirmed, binding),
      permission,
      measuresCost: usageProviderFor(agent) !== null,
      usageLimit: limit && { resetsAt: limit.resetsAt },
      failedToStart: isIn(record?.failed, binding)
    }
    return {
      id,
      agent,
      model: model ?? null,
      effort: effort ?? null,
      permission,
      eligibility: poolMemberEligibility({
        member,
        main,
        hasCostCap: loop.config.caps.maxCostUsd !== undefined,
        facts,
        now
      })
    }
  }

  const { model, optionValues } = loop.launchOverrides ?? {}
  const effort = optionValues?.effort
  return Promise.all([
    view(
      {
        id: MAIN_MEMBER_ID,
        agent: loop.agent,
        ...(model === undefined ? {} : { model }),
        ...(typeof effort === 'string' ? { effort } : {})
      },
      main.permission
    ),
    ...plan.pool.map((member) =>
      view(
        member,
        permissionOf(
          member.agent,
          memberLaunchOverrides(member, member.permissionMode ?? null),
          settings,
          'higher'
        )
      )
    )
  ])
}
