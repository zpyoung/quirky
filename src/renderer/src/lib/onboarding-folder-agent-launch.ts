import type { ExecutionHostId } from '../../../shared/execution-host'
import type { OnboardingState } from '../../../shared/onboarding-state-types'
import type { useAppStore } from '@/store'
import { resolveAgentLaunchExecutionContext } from '@/lib/launch-agent-execution-context'
import {
  planAgentSessionLaunch,
  structuredAgentSessionLaunchFeasible,
  type AgentSessionLaunchPlan
} from '@/lib/agent-session-launch-plan'
import { PI_BOLT_AGENT_ID, piBoltIsDefault } from '../../../shared/plugins/pi-bolt-agent-id'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import { newAgentLaunchRequestId } from '@/lib/agent-launch-request-id'
import {
  buildOnboardingFolderAgentStartup,
  onboardingFolderDefaultAgent,
  shouldSeedFolderAgentAfterDismissedOnboarding,
  type OnboardingFolderAgentStartup
} from '@/lib/onboarding-folder-agent-startup'
import { activateAndRevealWorktree } from '@/lib/worktree-activation'
import { beginStructuredAgentSessionProvisionalLaunch } from '@/lib/structured-agent-session-provisional-tab'

export type OnboardingFolderAgentLaunch = {
  agent: StructuredAgentId | null
  /** Null when no default agent applies. */
  plan: AgentSessionLaunchPlan | null
  startup?: OnboardingFolderAgentStartup
}

/** Why: lives beside the launch, not the startup builder, because the store root imports that
 *  builder eagerly and the planner's launch graph reaches back to the store root. */
export function resolveDismissedOnboardingFolderAgentLaunch(args: {
  store: ReturnType<typeof useAppStore.getState>
  onboarding: OnboardingState | null
  hasExistingProject: boolean
  executionHostId: string
  worktreeId: string
}): OnboardingFolderAgentLaunch {
  if (!shouldSeedFolderAgentAfterDismissedOnboarding(args.onboarding, args.hasExistingProject)) {
    return { agent: null, plan: null }
  }
  const settings = args.store.settings
  if (piBoltIsDefault(settings)) {
    const piBoltSwitchedOff: Partial<Record<string, boolean>> = settings?.nativeChatProviders ?? {}
    // Why: Pi-Bolt is chat-only, so this folder gets its structured chat or no agent at all —
    // never a terminal fallback to the stale TUI default. The chat is planned only when the
    // host this folder runs on can run it: its structured support (listed agent, host
    // capabilities, local or paired host) decides, and the host admits the launch itself.
    if (settings?.chatPluginEnabled === false || piBoltSwitchedOff[PI_BOLT_AGENT_ID] === false) {
      return { agent: PI_BOLT_AGENT_ID, plan: null }
    }
    const workspace = {
      kind: 'folder' as const,
      worktreeId: args.worktreeId,
      executionHostId: args.executionHostId
    }
    if (
      !structuredAgentSessionLaunchFeasible(args.store, {
        agent: PI_BOLT_AGENT_ID,
        requestedSurface: 'chat',
        workspace
      })
    ) {
      return { agent: PI_BOLT_AGENT_ID, plan: null }
    }
    const plan = planAgentSessionLaunch(args.store, {
      requestId: newAgentLaunchRequestId(),
      agent: PI_BOLT_AGENT_ID,
      requestedSurface: 'chat',
      workspace
    })
    return { agent: PI_BOLT_AGENT_ID, plan }
  }
  const agent = onboardingFolderDefaultAgent(settings)
  if (!agent) {
    return { agent: null, plan: null }
  }
  // Resolved once per added folder: adding it is the one action this chat serves.
  const plan = planAgentSessionLaunch(args.store, {
    requestId: newAgentLaunchRequestId(),
    agent,
    workspace: {
      kind: 'folder',
      worktreeId: args.worktreeId,
      executionHostId: args.executionHostId
    }
  })
  if (plan.route === 'structured-native-chat') {
    return { agent, plan }
  }
  const context = resolveAgentLaunchExecutionContext(args.store, { worktreeId: args.worktreeId })
  if (!context) {
    return { agent, plan }
  }
  const startup = buildOnboardingFolderAgentStartup(args.store.settings, {
    platform: context.resolvedLaunchPlatform,
    shell: undefined,
    isRemote: context.isRemote
  })
  return { agent, plan, startup }
}

/** Reveal a folder just added after dismissed onboarding and start its default agent on the
 *  planned route. Both add-folder paths (local store action, SSH dialog) share this; the store
 *  path must import it lazily because the launch graph reaches the store root. */
export async function revealOnboardingFolderWithAgentLaunch(args: {
  worktreeId: string
  executionHostId: ExecutionHostId | undefined
  launch: OnboardingFolderAgentLaunch
}): Promise<void> {
  const reveal = (
    startup: OnboardingFolderAgentStartup | undefined,
    providesInitialSurface = false
  ) =>
    activateAndRevealWorktree(args.worktreeId, {
      sidebarRevealBehavior: 'auto',
      ...(args.executionHostId ? { executionHostId: args.executionHostId } : {}),
      ...(startup ? { startup } : {}),
      ...(providesInitialSurface ? { providesInitialSurface: true } : {})
    })
  const { plan } = args.launch
  const structured = plan?.route === 'structured-native-chat'
  if (!structured) {
    reveal(args.launch.startup)
    return
  }
  beginStructuredAgentSessionProvisionalLaunch({
    plan,
    hooks: {},
    target: { worktreeId: args.worktreeId },
    beforeOpen: () => reveal(undefined, true) !== false
  })
}
