import { isTuiAgent } from '../../../../../../shared/tui-agent-config'
import type { TuiAgent } from '../../../../../../shared/tui-agent'
import type { StructuredAgentId } from '../../../../../../shared/agent-session-provider-handle'
import {
  canonicalPiBoltAgentId,
  PI_BOLT_WORKER_NAME
} from '../../../../../../shared/rpc-contract/orchestration-worker-start-params'
import { PI_BOLT_AGENT_ID } from '../../../../../../shared/plugins/pi-bolt-agent-id'
import {
  pluginAgentChatOnlyError,
  requireTerminalLaunchAgent
} from '../../../../../agent-launch/agent-launch-terminal-agent'
import { AgentLaunchSurfaceUnavailableError } from '../../../../../agent-launch/agent-launch-surface-refusal'
import type { QuirkyRuntimeService } from '../../../../quirky-runtime'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { FederationAttachStartInput } from '../federation/federation-start-schema'
import {
  assertWorkerLaunchPreferencesCreateTerminal,
  createWorkerLaunchReceipt,
  resolveWorkerLaunchPreferences
} from './worker-launch-preferences'
import type { WorkerStartInput } from './worker-start-schema'

type WorkerStartLaunch = ReturnType<typeof resolveWorkerLaunchPreferences>

export function validateFederatedWorkerStartPlacement(
  params: WorkerStartInput,
  createsWorktree: boolean
): void {
  // Federation starts terminal agents only, so a chat worker — canonical Pi-Bolt included,
  // under either spelling — is refused here rather than downgraded to a remote terminal.
  if (params.surface === 'chat' || canonicalPiBoltAgentId(params.agent)) {
    throw new AgentLaunchSurfaceUnavailableError(
      "Chat can't start here: this worker runs on a remote execution host."
    )
  }
  if (createsWorktree && !params.repo) {
    throw new OrchestrationError(
      'invalid_argument',
      'Remote new-top-level requires an explicit --repo from remote discovery.'
    )
  }
  if (createsWorktree && params.terminal) {
    throw new OrchestrationError(
      'invalid_argument',
      '--terminal cannot combine with remote new-worktree creation.'
    )
  }
  if (!createsWorktree && (params.name || params.repo || params.baseBranch || params.setup)) {
    throw new OrchestrationError(
      'invalid_argument',
      'Creation and setup options apply only to remote new-top-level worktrees.'
    )
  }
  if (params.terminal && params.agent) {
    throw new OrchestrationError(
      'invalid_argument',
      '--terminal reuses an existing agent and cannot combine with --agent.'
    )
  }
  if (!params.terminal && !params.agent) {
    throw new OrchestrationError(
      'agent_unconfigured',
      'A configured --agent is required when remote worker-start creates a terminal.'
    )
  }
}

export function prepareLocalWorkerStart(args: {
  params: WorkerStartInput
  createsWorktree: boolean
  runtime: QuirkyRuntimeService
  openCodeModelLaunchSupported?: boolean
}): { agent: StructuredAgentId | undefined; launch: WorkerStartLaunch } {
  const { params, createsWorktree, runtime } = args
  assertWorkerLaunchPreferencesCreateTerminal(params)
  if (params.terminal && params.agent) {
    throw new OrchestrationError(
      'invalid_argument',
      '--terminal reuses an existing agent and cannot combine with --agent.'
    )
  }
  if (createsWorktree && params.terminal) {
    throw new OrchestrationError(
      'invalid_argument',
      '--terminal cannot combine with new-worktree creation.'
    )
  }
  if (!createsWorktree && (params.name || params.repo || params.baseBranch || params.setup)) {
    throw new OrchestrationError(
      'invalid_argument',
      'Creation and setup options apply only to new-child or new-top-level worktrees.'
    )
  }
  return resolveWorkerStartAgent({
    runtime,
    openCodeModelLaunchSupported: args.openCodeModelLaunchSupported,
    createsWorktree,
    terminal: params.terminal,
    agent: params.agent,
    model: params.model,
    effort: params.effort,
    missingAgentMessage: 'A configured --agent is required when worker-start creates a terminal.'
  })
}

export function prepareFederationAttachmentWorkerStart(args: {
  params: FederationAttachStartInput
  createsWorktree: boolean
  runtime: QuirkyRuntimeService
  openCodeModelLaunchSupported?: boolean
}): { agent: TuiAgent | undefined; launch: WorkerStartLaunch } {
  const { params, createsWorktree, runtime } = args
  assertWorkerLaunchPreferencesCreateTerminal(params)
  // A federated worker starts a terminal agent only; canonical Pi-Bolt is chat-only, so it
  // is refused here on the receiving host too, never alias-resolved into a terminal agent.
  if (canonicalPiBoltAgentId(params.agent)) {
    throw pluginAgentChatOnlyError()
  }
  if (createsWorktree && !params.repo) {
    throw new OrchestrationError(
      'invalid_argument',
      'A remote new-top-level worktree requires an explicit --repo.'
    )
  }
  if (createsWorktree && params.terminal) {
    throw new OrchestrationError(
      'invalid_argument',
      '--terminal cannot combine with remote new-worktree creation.'
    )
  }
  if (
    !createsWorktree &&
    (params.name || params.repo || params.baseBranch || params.setup || params.setupSource)
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      'Creation and setup options apply only to remote new-top-level worktrees.'
    )
  }
  if (params.terminal && params.agent) {
    throw new OrchestrationError(
      'invalid_argument',
      '--terminal reuses an existing agent and cannot combine with --agent.'
    )
  }
  const resolved = resolveWorkerStartAgent({
    runtime,
    openCodeModelLaunchSupported: args.openCodeModelLaunchSupported,
    createsWorktree,
    terminal: params.terminal,
    agent: params.agent,
    model: params.model,
    effort: params.effort,
    missingAgentMessage:
      'A configured --agent is required when federated worker-start creates a terminal.'
  })
  // Canonical Pi-Bolt was refused above; anything else resolved here runs in a terminal.
  return {
    agent: resolved.agent ? requireTerminalLaunchAgent(resolved.agent) : undefined,
    launch: resolved.launch
  }
}

function resolveWorkerStartAgent(args: {
  runtime: QuirkyRuntimeService
  openCodeModelLaunchSupported?: boolean
  createsWorktree: boolean
  terminal?: string
  agent?: string
  model?: string
  effort?: string
  missingAgentMessage: string
}): { agent: StructuredAgentId | undefined; launch: WorkerStartLaunch } {
  // Canonical Pi-Bolt resolves to its registered id here, before any configured-alias
  // lookup: it is a chat-only structured agent, never an executable alias selector, and a
  // terminal can never run it. Every other resolved agent below is a terminal agent.
  const piBoltAgent = canonicalPiBoltAgentId(args.agent)
  if (piBoltAgent) {
    assertCanonicalPiBoltLaunchEnabled(args.runtime)
    return {
      agent: piBoltAgent,
      launch: resolveWorkerLaunchPreferences({
        agent: piBoltAgent,
        openCodeModelLaunchSupported: args.openCodeModelLaunchSupported,
        createsWorktree: args.createsWorktree,
        model: args.model,
        effort: args.effort
      })
    }
  }
  const agent = args.agent
    ? isTuiAgent(args.agent)
      ? args.agent
      : args.runtime.resolveOrchestrationAgentLauncher?.(args.agent)
    : undefined
  if (!args.terminal && !agent) {
    throw new OrchestrationError('agent_unconfigured', args.missingAgentMessage)
  }
  if (agent) {
    args.runtime.validateOrchestrationAgentLauncher(agent)
    return {
      agent,
      launch: resolveWorkerLaunchPreferences({
        agent,
        openCodeModelLaunchSupported: args.openCodeModelLaunchSupported,
        createsWorktree: args.createsWorktree,
        model: args.model,
        effort: args.effort
      })
    }
  }
  return {
    agent: undefined,
    launch: {
      preferences: undefined,
      receipt: createWorkerLaunchReceipt({ agent: null })
    }
  }
}

/** Pi-Bolt is switched off through the chat settings, never `disabledTuiAgents`: it is off
 *  when its native chat provider choice is false or the chat plugin master switch is off. */
function assertCanonicalPiBoltLaunchEnabled(runtime: QuirkyRuntimeService): void {
  const settings = runtime.requireStore().getSettings()
  const switchedOff = Object.entries(settings.nativeChatProviders ?? {}).some(
    ([agent, enabled]) => agent === PI_BOLT_AGENT_ID && enabled === false
  )
  if (settings.chatPluginEnabled === false || switchedOff) {
    throw new OrchestrationError(
      'agent_unconfigured',
      `Agent ${PI_BOLT_WORKER_NAME} is disabled. Choose an enabled agent.`
    )
  }
}
