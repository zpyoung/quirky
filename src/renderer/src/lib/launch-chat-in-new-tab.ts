import { resolveNewChatEngine } from '../../../shared/chat-provider'
import { PI_BOLT_AGENT_ID } from '../../../shared/plugins/pi-bolt-agent-id'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import type { ExecutionHostId } from '../../../shared/execution-host'
import type { LaunchSource } from '../../../shared/agent-kind'
import type { StructuredNativeChatBlocker } from '../../../shared/structured-native-chat-launch-route'
import type { TuiAgent } from '../../../shared/tui-agent'
import { isTuiAgent } from '../../../shared/tui-agent-config'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import {
  captureNativeChatComposerFocusIntent,
  type NativeChatComposerFocusIntent
} from '@/components/native-chat/use-native-chat-composer-reveal-focus'
import {
  buildAgentLaunchRouteInput,
  workspaceKindForWorktreeId
} from '@/lib/agent-launch-route-input'
import { loadDetectedAgentsForWorktree } from '@/lib/agent-detection-target-inventory'
import { structuredAgentLaunchSupport } from '@/lib/agent-launch-routing'
import { newAgentLaunchRequestId } from '@/lib/agent-launch-request-id'
import { launchPluginAgentChat } from '@/lib/plugin-agent-chat-launch'
import { launchAgentInNewTab, type LaunchAgentInNewTabResult } from '@/lib/launch-agent-in-new-tab'
import { listRunnableChatEngines } from '@/lib/runnable-chat-engines'
import {
  dropStructuredLaunchPicksForRequest,
  holdStructuredLaunchPicksForRequest
} from '@/lib/structured-agent-session-launch-registry-request-picks'
import { isWebClientLocation } from '@/lib/web-client-location'
import { narrowStructuredLaunchSeedOptions } from '../../../shared/native-chat-session-option-defaults'
import {
  agentLaunchOverridesToSessionOptionValues,
  type AgentLaunchOverrides
} from '../../../shared/fork-automation-launch-settings/agent-launch-overrides'

/** Opens a chat on a built-in engine when none is runnable, so its composer can say why. */
const NO_ENGINE_PLACEHOLDER: TuiAgent = 'claude'

/** Blockers that say "not yet known" rather than "no": the host's own admission decides those. */
const UNSETTLED_BLOCKERS: readonly StructuredNativeChatBlocker[] = [
  'runtime-capability-unknown',
  'agent-without-structured-session'
]

export type LaunchChatInNewTabArgs = {
  worktreeId: string
  selectedExecutionHostId?: ExecutionHostId
  /** Omitted: `resolveNewChatEngine` over the engines the workspace's host can run. */
  engine?: StructuredAgentId
  /** Wins over the saved New chats model; only meaningful with `engine`. */
  model?: string
  launchOverrides?: AgentLaunchOverrides
  prompt?: string
  groupId?: string
  promptDelivery?: 'auto-submit' | 'draft' | 'submit-after-ready'
  launchSource?: LaunchSource
  onPromptDelivered?: () => void
  promptKeptByCaller?: true
  /** Captured by the caller at the action; otherwise captured on entry, before any host wait. */
  focusIntent?: NativeChatComposerFocusIntent
  activate?: false
  pendingActivationSpawn?: boolean
}

/** What a chat launch opened; a plugin agent's chat has no terminal startup plan. */
export type ChatTabLaunch = Omit<
  NonNullable<LaunchAgentInNewTabResult>,
  'startupPlan' | 'pasteDraftAfterLaunch'
>

export type LaunchChatResult =
  | {
      kind: 'opened'
      /** Null while the chat's tab waits on its host, as a chat opened with a prompt does. */
      tabId: string | null
      launch: ChatTabLaunch
    }
  | { kind: 'refused'; reason: ChatLaunchRefusal }

/** Renderer-only: the Chat setting is off, which the shared launch route knows nothing about. */
export type ChatLaunchRefusal = StructuredNativeChatBlocker | 'chat-disabled'

export function chatLaunchRefusalText(reason: ChatLaunchRefusal): string {
  switch (reason) {
    case 'chat-disabled':
      return translate(
        'components.chatPlugin.launch.disabledBody',
        'Chat is disabled. Enable it, or start a separate terminal session.'
      )
    case 'remote-execution-host':
      return translate(
        'auto.lib.launchChatInNewTab.refusedRemoteHost',
        "Chat can't start here: it needs a Quirky host."
      )
    case 'project-runtime':
      return translate(
        'auto.lib.launchChatInNewTab.refusedProjectRuntime',
        "Chat can't start here: this project's runtime doesn't support it."
      )
    case 'client-capability':
      return translate(
        'auto.lib.launchChatInNewTab.refusedClient',
        "Chat can't start here: this client can't open chats on that host."
      )
    case 'agent-without-structured-session':
    case 'custom-start-directory':
    case 'reused-terminal':
    case 'runtime-capability':
    case 'runtime-capability-unknown':
      return translate(
        'auto.lib.launchChatInNewTab.refusedHost',
        "Chat can't start here: this host doesn't run chats."
      )
  }
}

/**
 * Opens a draft Chat tab: the composer picks the engine, and nothing is created on the host until
 * the first send. Refuses, never falls back to a terminal, when the workspace can't run a chat.
 */
export async function launchChatInNewTab(args: LaunchChatInNewTabArgs): Promise<LaunchChatResult> {
  if (useAppStore.getState().settings?.chatPluginEnabled === false) {
    args.focusIntent?.cancel()
    return { kind: 'refused', reason: 'chat-disabled' }
  }
  // Captured before the engine lookup can wait on the host, so focus follows the user's action.
  const focusIntent = args.focusIntent ?? captureNativeChatComposerFocusIntent()
  const resolved = await resolveChatEngine(args)
  return openChatTab({ ...args, focusIntent }, resolved)
}

/** The launch itself, for a caller that already holds the engine answer and can't wait. */
export function openChatTab(
  args: LaunchChatInNewTabArgs,
  resolved: { engine: StructuredAgentId | null; model?: string }
): LaunchChatResult {
  const { worktreeId, focusIntent } = args
  const agent: StructuredAgentId = resolved.engine ?? NO_ENGINE_PLACEHOLDER
  const refusal = chatRefusalFor(agent, worktreeId)
  if (refusal) {
    focusIntent?.cancel()
    return { kind: 'refused', reason: refusal }
  }
  const draft = !args.prompt?.trim()
  const requestId = newAgentLaunchRequestId()
  const picks = narrowStructuredLaunchSeedOptions({
    ...(resolved.model ? { model: resolved.model } : {}),
    ...agentLaunchOverridesToSessionOptionValues(args.launchOverrides)
  })
  if (resolved.engine !== null && picks) {
    holdStructuredLaunchPicksForRequest(requestId, picks)
  }
  const request = {
    requestId,
    worktreeId,
    ...(focusIntent ? { focusIntent } : {}),
    ...(draft ? { draft: true as const } : {}),
    ...(args.selectedExecutionHostId
      ? { selectedExecutionHostId: args.selectedExecutionHostId }
      : {}),
    ...(args.prompt !== undefined ? { prompt: args.prompt } : {}),
    ...(args.groupId ? { groupId: args.groupId } : {}),
    ...(args.promptDelivery ? { promptDelivery: args.promptDelivery } : {}),
    ...(args.launchSource ? { launchSource: args.launchSource } : {}),
    ...(args.onPromptDelivered ? { onPromptDelivered: args.onPromptDelivered } : {}),
    ...(args.promptKeptByCaller ? { promptKeptByCaller: args.promptKeptByCaller } : {}),
    ...(args.activate === false ? { activate: false as const } : {}),
    ...(args.pendingActivationSpawn ? { pendingActivationSpawn: true } : {})
  }
  const launch = isTuiAgent(agent)
    ? launchAgentInNewTab({ ...request, requestedSurface: 'chat', agent })
    : launchPluginAgentChat({ ...request, agent })
  if (!launch) {
    dropStructuredLaunchPicksForRequest(requestId)
    return { kind: 'refused', reason: 'runtime-capability' }
  }
  const forgetUnclaimedPicks = (): void => dropStructuredLaunchPicksForRequest(requestId)
  if (launch.structuredSettlement) {
    void launch.structuredSettlement.then(forgetUnclaimedPicks, forgetUnclaimedPicks)
  } else {
    forgetUnclaimedPicks()
  }
  const tabId = launch.surface.kind === 'local-chat' ? launch.surface.tabId : null
  return { kind: 'opened', tabId, launch }
}

async function resolveChatEngine(
  args: LaunchChatInNewTabArgs
): Promise<{ engine: StructuredAgentId | null; model?: string }> {
  const { settings } = useAppStore.getState()
  if (args.engine !== undefined) {
    const saved = settings?.newChatEngine
    const model = args.model ?? (saved?.agent === args.engine ? saved.model : undefined)
    return { engine: args.engine, ...(model ? { model } : {}) }
  }
  const detected = await loadDetectedAgentsForWorktree(useAppStore.getState(), args.worktreeId)
  return resolveNewChatEngine({
    settings: settings ?? {},
    available: listRunnableChatEngines(useAppStore.getState(), args.worktreeId, detected)
  })
}

function chatRefusalFor(
  agent: StructuredAgentId,
  worktreeId: string
): StructuredNativeChatBlocker | null {
  if (isWebClientLocation()) {
    return 'client-capability'
  }
  const state = useAppStore.getState()
  if (agent === PI_BOLT_AGENT_ID && !listRunnableChatEngines(state, worktreeId).includes(agent)) {
    return 'agent-without-structured-session'
  }
  const support = structuredAgentLaunchSupport(
    buildAgentLaunchRouteInput(state, {
      agent,
      requestedSurface: 'chat',
      workspace: { kind: workspaceKindForWorktreeId(worktreeId), worktreeId }
    })
  )
  return support.supported || UNSETTLED_BLOCKERS.includes(support.blocker) ? null : support.blocker
}
