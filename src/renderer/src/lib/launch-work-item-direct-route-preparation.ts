import type { TuiAgent } from '../../../shared/tui-agent'
import type { AppState } from '@/store/types'
import { getConnectionId } from '@/lib/connection-context'
import type { RepoHostFields } from '@/lib/agent-detection-target-inventory'
import {
  refineLocalLaunchPlatform,
  resolveRepoExecutionHostPlatform,
  type KnownExecutionHostPlatform
} from '@/lib/execution-host-facts'
import type {
  AgentSessionLaunchPlan,
  planAgentSessionLaunch
} from '@/lib/agent-session-launch-plan'
import type { AgentLaunchRequestId } from '@/lib/agent-launch-request-id'
import {
  buildDirectWorkItemStartup,
  resolveDirectWorkItemAgent
} from '@/lib/launch-work-item-direct-agent-routing'
import type { AgentLaunchOptionSelection } from '../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import { resolveSourceControlWorkspaceTerminalArgs } from '@/lib/source-control-terminal-launch'
import { getRepoExecutionHostId, parseExecutionHostId } from '../../../shared/execution-host'

export type DirectWorkItemAgentLaunchPreparation = {
  launchConnectionId: string | null
  unavailable: boolean
  effectiveAgent: TuiAgent | null
  startupPlan: ReturnType<typeof buildDirectWorkItemStartup>['startupPlan']
  draftLaunchedNatively: boolean
  startupPlanFailed: boolean
  structuredLaunch: boolean
  /** Null when no agent was selected. */
  plan: AgentSessionLaunchPlan | null
}

type DirectLaunchHostArgs = {
  latestStore: AppState
  repoHost: RepoHostFields
  launchPlatform?: NodeJS.Platform
  repoLaunchHost: KnownExecutionHostPlatform
}

function resolveDirectWorkItemLaunchHost(args: DirectLaunchHostArgs): KnownExecutionHostPlatform {
  // Why the repo's owner: the worktree was created on that host and may not be hydrated yet.
  const fact = resolveRepoExecutionHostPlatform(args.latestStore, args.repoHost)
  return refineLocalLaunchPlatform(
    fact.kind === 'known' ? fact : args.repoLaunchHost,
    args.launchPlatform
  )
}

export async function prepareDirectWorkItemAgentLaunch(args: {
  worktreeId: string
  repoId: string
  agentOverride?: TuiAgent
  agentArgs?: string | null
  /** Present for a Source Control recipe, including an empty selection that follows Agents defaults. */
  launchOptions?: AgentLaunchOptionSelection | null
  repoConnectionId: string | null
  repoHost: RepoHostFields & { path: string }
  detectedAgentsPromise: Promise<string[]> | null
  latestStore: AppState
  settings: AppState['settings']
  draftContent: string
  promptDelivery: 'draft' | 'submit-after-ready'
  launchPlatform?: NodeJS.Platform
  /** Host the repo creates worktrees on; stands in while the new worktree is not hydrated. */
  repoLaunchHost: KnownExecutionHostPlatform
  planLaunch: typeof planAgentSessionLaunch
  /** The start action this launch serves. */
  requestId: AgentLaunchRequestId
}): Promise<DirectWorkItemAgentLaunchPreparation> {
  const launchConnectionId = getConnectionId(args.worktreeId) ?? args.repoConnectionId
  const agentSelection = await resolveDirectWorkItemAgent({
    agentOverride: args.agentOverride,
    worktreeId: args.worktreeId,
    repoHost: args.repoHost,
    launchConnectionId,
    repoConnectionId: args.repoConnectionId,
    detectedAgentsPromise: args.detectedAgentsPromise,
    latestStore: args.latestStore
  })
  if (agentSelection.unavailable) {
    return {
      launchConnectionId,
      unavailable: true,
      effectiveAgent: null,
      startupPlan: null,
      draftLaunchedNatively: false,
      startupPlanFailed: false,
      structuredLaunch: false,
      plan: null
    }
  }

  const effectiveAgent = agentSelection.agent
  if (effectiveAgent) {
    // Persist the choice so ownership and removal safety see the selected agent.
    void args.latestStore
      .updateWorktreeMeta(args.worktreeId, { createdWithAgent: effectiveAgent })
      .catch(() => {
        // Non-critical: activation still has the explicit startup below.
      })
  }
  const repoHost = parseExecutionHostId(getRepoExecutionHostId(args.repoHost))
  const terminalArgs =
    effectiveAgent && args.launchOptions
      ? await resolveSourceControlWorkspaceTerminalArgs({
          state: args.latestStore,
          worktreeId: args.worktreeId,
          executionEnvironmentId: repoHost?.kind === 'runtime' ? repoHost.environmentId : undefined,
          agent: effectiveAgent,
          agentArgs: args.agentArgs,
          launchOptions: args.launchOptions
        })
      : args.agentArgs
  const { startupPlan, draftLaunchedNatively, startupPlanFailed } = buildDirectWorkItemStartup({
    agent: effectiveAgent,
    agentArgs: terminalArgs,
    draftContent: args.draftContent,
    promptDelivery: args.promptDelivery,
    settings: args.settings,
    launchHost: resolveDirectWorkItemLaunchHost(args),
    launchConnectionId
  })

  const plan =
    effectiveAgent === null
      ? null
      : args.planLaunch(args.latestStore, {
          requestId: args.requestId,
          agent: effectiveAgent,
          workspace: { kind: 'git-worktree', worktreeId: args.worktreeId, repoId: args.repoId },
          prompt: args.draftContent,
          promptDelivery: args.promptDelivery
        })
  const structuredLaunch = plan?.route === 'structured-native-chat'

  return {
    launchConnectionId,
    unavailable: false,
    effectiveAgent,
    startupPlan,
    draftLaunchedNatively,
    startupPlanFailed,
    structuredLaunch,
    plan
  }
}
