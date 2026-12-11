import {
  planAgentSessionLaunch,
  type AgentSessionLaunchPlan,
  type AgentSessionLaunchRequest
} from '@/lib/agent-session-launch-plan'
import { useAppStore } from '@/store'
import type { AgentStartupPlan } from '@/lib/tui-agent-startup'
import { planLaunchAgentStartupPrompt } from '@/lib/launch-agent-startup-prompt-plan'
import { persistAgentLaunchTabOrder } from '@/lib/launch-agent-tab-order'
import { seedNativeChatLaunchDraftForAgentTab } from '@/lib/agent-launch-prompt-delivery'
import { pasteAgentLaunchPromptOnceReady } from '@/lib/launch-agent-tab-prompt-paste'
import {
  launchNewTabPromptThroughHost,
  newTabPromptLaunchesThroughHost
} from '@/lib/launch-agent-new-tab-host-route'
import { runtimeEnvironmentIdWithLegacyFallbackUnlessTwin } from '@/lib/worktree-runtime-owner'
import { isWebRuntimeSessionActive } from '@/runtime/web-runtime-session-environment'
import { launchAgentInWebHostTab } from '@/lib/launch-agent-web-host-tab'
import { TUI_AGENT_CONFIG } from '../../../shared/tui-agent-config'
import type { SessionOptionValue } from '../../../shared/native-chat-session-options'
import {
  agentLaunchOverridesToSessionOptionValues,
  type AgentLaunchOverrides
} from '../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import type { TuiAgent } from '../../../shared/tui-agent'
import type { LaunchSource } from '../../../shared/agent-kind'
import { peekAgentLaunchExecutionContext } from '@/lib/launch-agent-execution-context'
import { buildAgentLaunchStartupBase } from '@/lib/launch-agent-in-new-tab-check'
import { launchStructuredAgentFromNewTab } from '@/lib/launch-agent-in-new-tab-structured-route'
import type { StructuredAgentLaunchSettlement } from '@/lib/structured-agent-launch-settlement'
import type { StructuredLaunchTerminal } from '@/lib/structured-agent-session-launch-admission'
import { workspaceKindForWorktreeId } from '@/lib/agent-launch-route-input'
import type { AgentLaunchRequestId } from '@/lib/agent-launch-request-id'
import type { NativeChatComposerFocusIntent } from '@/components/native-chat/use-native-chat-composer-reveal-focus'
import { tuiAgentToAgentKind } from '../../../shared/agent-kind'
import { notifyAgentLaunchRefusal, type AgentLaunchRefusal } from '@/lib/agent-launch-refusal'
import { translate } from '@/i18n/i18n'
import { planAgentCliArgsSuffix } from '@/lib/tui-agent-startup'

/** The user action this launch serves: minted where that action is handled, or carried by the
 *  route the caller already planned for it. */
type LaunchAgentInNewTabRequest =
  | { requestId: AgentLaunchRequestId; agentSessionLaunchPlan?: undefined }
  | {
      /** Keeps a preflighted route authoritative across workspace creation. */
      agentSessionLaunchPlan: AgentSessionLaunchPlan
      requestId?: undefined
    }

export type LaunchAgentInNewTabArgs = LaunchAgentInNewTabRequest & {
  /** Absent means a terminal: only a caller that asks for a chat gets one. */
  requestedSurface?: AgentSessionLaunchRequest['requestedSurface']
  selectedExecutionHostId?: AgentSessionLaunchRequest['selectedExecutionHostId']
  /** Opens the chat without creating its session until the first send. */
  draft?: true
  agent: TuiAgent
  worktreeId: string
  /** Captured at a new-chat action before the host can delay route selection. */
  focusIntent?: NativeChatComposerFocusIntent
  /** Tab group the user launched from; keeps split-group launches in that pane instead of the active group. */
  groupId?: string
  /** Optional initial prompt; delivery depends on `promptDelivery` and the agent's prompt mode. */
  prompt?: string
  /** Optional CLI arguments appended to the selected agent command. */
  agentArgs?: string | null
  /** Explicit session options folded into the launch command. */
  sessionOptions?: Record<string, SessionOptionValue>
  includeSessionOptionCatalogDefaults?: boolean
  launchOverrides?: AgentLaunchOverrides
  initialCwd?: string | null
  /** How to deliver the prompt: `draft` leaves it editable, `submit-after-ready` sends it once the TUI is ready. */
  promptDelivery?: 'auto-submit' | 'draft' | 'submit-after-ready'
  /** Telemetry surface that initiated this launch. Defaults to the tab-bar quick-launch entry point. */
  launchSource?: LaunchSource
  /** User-authored Quick Command label for local tabs created from the tab bar. */
  quickCommandLabel?: string | null
  /** Shell platform for the startup command; defaults to renderer OS. SSH/WSL worktrees run Linux even from Windows. */
  launchPlatform?: NodeJS.Platform
  /** Called after the prompt is actually delivered to the agent input path. */
  onPromptDelivered?: () => void
  /** The caller keeps the prompt's text if it does not go out (notes), so no composer gets it. */
  promptKeptByCaller?: true
  /**
   * Called before `onPromptDelivered` when the paste was written without ever observing the
   * agent's composer, so the launch cannot claim the prompt arrived. Fires only on the
   * terminal route, whose readiness signal the client watches itself.
   */
  onPromptDeliveryUnconfirmed?: () => void
  /** Keep terminal launches in a floating workspace from taking global selection. */
  activate?: boolean
  /** The launch seeds a workspace being opened, so its PTY spawn must not reshuffle Recent. */
  pendingActivationSpawn?: boolean
  /** A caller with its own failure surface owns the refusal instead of showing a second toast. */
  onLaunchRefused?: (refusal: AgentLaunchRefusal) => void
  /** Lets a workspace reveal itself before the selected surface opens. */
  beforeSurfaceOpen?: (
    surface: { kind: 'local-terminal' } | { kind: 'host-published' }
  ) => boolean | void
}

/** `host-published`: the surface opens once its host answers; `local-chat` opened before it did. */
export type AgentLaunchSurface =
  | { kind: 'local-terminal'; tabId: string }
  | { kind: 'local-chat'; tabId: string }
  | { kind: 'host-published' }

export type LaunchAgentInNewTabResult = {
  surface: AgentLaunchSurface
  startupPlan?: AgentStartupPlan
  pasteDraftAfterLaunch: boolean
  promptDeliveryResult?: Promise<{ delivered: boolean; failureNotified: boolean }>
  /** Structured route only: what the launch did once it settled. The call stays synchronous. */
  terminalCompletion?: StructuredLaunchTerminal['completion']
  structuredSettlement?: Promise<StructuredAgentLaunchSettlement>
} | null

function refuseAgentLaunch(args: LaunchAgentInNewTabArgs, refusal: AgentLaunchRefusal): null {
  args.focusIntent?.cancel()
  if (args.onLaunchRefused) {
    args.onLaunchRefused(refusal)
  } else {
    notifyAgentLaunchRefusal(args.agent, refusal)
  }
  return null
}

export function shouldQueueTerminalFocusAfterMenuClose(
  result: NonNullable<LaunchAgentInNewTabResult>
): boolean {
  return result.surface.kind === 'host-published'
}

/**
 * Create a new terminal tab and queue the agent's launch command, optionally
 * with an initial prompt.
 *
 * Submission mode follows `promptInjectionMode`: argv/flag agents fold the
 * prompt into the launch command; followup-path agents launch empty and get a
 * post-ready draft paste. Callers can override via `promptDelivery`.
 *
 * Returns `null` when a launch is refused, pending on the host, or cancelled.
 */
function launchAgentInNewTabInternal(args: LaunchAgentInNewTabArgs): LaunchAgentInNewTabResult {
  const {
    agent,
    worktreeId,
    groupId,
    prompt,
    agentArgs,
    sessionOptions,
    includeSessionOptionCatalogDefaults,
    initialCwd,
    promptDelivery = 'auto-submit',
    launchSource,
    quickCommandLabel,
    launchPlatform,
    onPromptDelivered,
    onPromptDeliveryUnconfirmed,
    pendingActivationSpawn,
    beforeSurfaceOpen,
    activate
  } = args
  const store = useAppStore.getState()
  const trimmedPrompt = prompt?.trim() ?? ''
  const hasPrompt = trimmedPrompt.length > 0
  const isFollowupPath = TUI_AGENT_CONFIG[agent].promptInjectionMode === 'stdin-after-start'
  // Why: a followup-path agent gets its prompt pasted unsubmitted after start, so route it as a draft.
  const routePromptDelivery =
    hasPrompt && isFollowupPath && promptDelivery === 'auto-submit' ? 'draft' : promptDelivery

  // Why first: a structured chat is created on whichever runtime owns the workspace, a paired
  // server included, so only a non-structured route falls through to the host-published terminal.
  const plan =
    args.requestId === undefined
      ? args.agentSessionLaunchPlan
      : planAgentSessionLaunch(store, {
          requestId: args.requestId,
          agent,
          requestedSurface: args.requestedSurface,
          selectedExecutionHostId: args.selectedExecutionHostId,
          workspace: { kind: workspaceKindForWorktreeId(worktreeId), worktreeId },
          prompt: trimmedPrompt,
          promptDelivery: routePromptDelivery,
          tuiCustomization: { cwd: initialCwd },
          onPromptDelivered,
          ...(args.promptKeptByCaller ? { promptKeptByCaller: true as const } : {}),
          ...(args.draft ? { draft: true as const } : {})
        })
  if (plan?.route === 'structured-native-chat') {
    const structured = launchStructuredAgentFromNewTab({
      plan,
      worktreeId,
      ...(args.focusIntent ? { focusIntent: args.focusIntent } : {}),
      ...(groupId ? { groupId } : {}),
      ...(beforeSurfaceOpen ? { beforeSurfaceOpen } : {}),
      // The host's "no" opens this same launch as a terminal, with the caller's arguments.
      openTerminal: (terminalPlan, terminalActivate, onLaunchRefused) =>
        launchAgentInNewTabInternal({
          ...args,
          beforeSurfaceOpen: undefined,
          onLaunchRefused,
          ...(terminalActivate === false ? { prompt: undefined, activate: false } : {}),
          requestId: undefined,
          agentSessionLaunchPlan: terminalPlan
        })
    })
    if (!structured) {
      args.focusIntent?.cancel()
      return null
    }
    return structured
  }

  const ready = peekAgentLaunchExecutionContext(store, { worktreeId, launchPlatform })
  if (ready.kind === 'withheld') {
    return refuseAgentLaunch(
      args,
      ready.waiting ? { kind: 'waiting' } : { kind: 'blocked', reason: ready.reason }
    )
  }
  const executionContext = ready.context
  const { isRemote } = executionContext
  const pickerOptions = agentLaunchOverridesToSessionOptionValues(args.launchOverrides)
  const startupPlanBase = buildAgentLaunchStartupBase(store, {
    agent,
    executionContext,
    agentArgs: args.launchOverrides?.agentArgs ?? agentArgs,
    sessionOptions: pickerOptions ?? sessionOptions,
    includeSessionOptionCatalogDefaults: args.launchOverrides
      ? false
      : includeSessionOptionCatalogDefaults
  })
  const { startupPlan, pasteDraftAfterLaunch, submitPastedPrompt } = planLaunchAgentStartupPrompt({
    base: startupPlanBase,
    prompt: trimmedPrompt,
    promptDelivery,
    isFollowupPath
  })
  if (!startupPlan) {
    const argsPlan = planAgentCliArgsSuffix(
      startupPlanBase.agentArgs,
      executionContext.queuedShell ??
        (executionContext.resolvedLaunchPlatform === 'win32' ? 'powershell' : 'posix')
    )
    return refuseAgentLaunch(args, {
      kind: 'blocked',
      reason: !argsPlan.ok
        ? argsPlan.error
        : translate(
            'components.agentSessionContinuation.checkTerminalCommand',
            'Check the agent command and arguments in Agent settings, or start the agent in a terminal.'
          )
    })
  }
  let promptDeliveryResult: Promise<{ delivered: boolean; failureNotified: boolean }> | undefined

  args.focusIntent?.cancel()
  const runtimeEnvironmentId = runtimeEnvironmentIdWithLegacyFallbackUnlessTwin(store, worktreeId)
  if (isWebRuntimeSessionActive(runtimeEnvironmentId)) {
    if (beforeSurfaceOpen?.({ kind: 'host-published' }) === false) {
      return null
    }
    const webHostDelivery = launchAgentInWebHostTab({
      agent,
      worktreeId,
      environmentId: runtimeEnvironmentId,
      groupId,
      cwd: initialCwd,
      startupPlan,
      prompt: trimmedPrompt,
      promptDelivery,
      pastePromptAfterReady: pasteDraftAfterLaunch,
      submitPastedPrompt,
      agentArgs,
      useLaunchOverrides:
        args.launchOverrides !== undefined || includeSessionOptionCatalogDefaults === false,
      ...(pickerOptions ? { pickerOptions } : {}),
      // Why: omission means terminal locally, but would let a paired host apply
      // its own default; send the client's resolved terminal choice explicitly.
      viewMode: 'terminal',
      ...(activate === false ? { activate } : {}),
      onPromptDelivered
    })
    return {
      surface: { kind: 'host-published' },
      terminalCompletion: webHostDelivery,
      startupPlan,
      pasteDraftAfterLaunch: pasteDraftAfterLaunch !== null,
      ...(pasteDraftAfterLaunch !== null && promptDelivery === 'submit-after-ready'
        ? { promptDeliveryResult: webHostDelivery }
        : {})
    }
  }

  if (beforeSurfaceOpen?.({ kind: 'local-terminal' }) === false) {
    return null
  }
  if (
    pasteDraftAfterLaunch !== null &&
    newTabPromptLaunchesThroughHost({ promptDelivery, pastesPrompt: true, isRemote })
  ) {
    const launched = launchNewTabPromptThroughHost({
      agent,
      worktreeId,
      ...(groupId ? { groupId } : {}),
      prompt: trimmedPrompt,
      ...(agentArgs !== undefined ? { agentArgs } : {}),
      ...(pickerOptions || sessionOptions
        ? { sessionOptions: pickerOptions ?? sessionOptions }
        : {}),
      ...(initialCwd?.trim() ? { cwd: initialCwd } : {}),
      // The same source main's window stamps on its own launches.
      launchSource: launchSource ?? 'tab_bar_quick_launch',
      quickCommandLabel,
      ...(pendingActivationSpawn ? { pendingActivationSpawn: true } : {}),
      pasteContent: pasteDraftAfterLaunch,
      submit: submitPastedPrompt,
      ...(onPromptDelivered ? { onPromptDelivered } : {}),
      ...(onPromptDeliveryUnconfirmed ? { onPromptDeliveryUnconfirmed } : {})
    })
    return {
      surface: { kind: 'local-terminal', tabId: launched.tabId },
      startupPlan,
      pasteDraftAfterLaunch: true,
      promptDeliveryResult: launched.promptDeliveryResult
    }
  }
  const tab = store.createTab(worktreeId, groupId, undefined, {
    launchAgent: agent,
    quickCommandLabel,
    ...(pendingActivationSpawn ? { pendingActivationSpawn: true } : {}),
    ...(activate === false ? { activate: false } : {}),
    pendingStartup: {
      command: startupPlan.launchCommand,
      ...(startupPlan.env ? { env: startupPlan.env } : {}),
      launchConfig: startupPlan.launchConfig,
      launchAgent: agent,
      ...(agentArgs !== undefined ? { agentArgsOverride: agentArgs } : {}),
      ...(startupPlan.startupCommandDelivery
        ? { startupCommandDelivery: startupPlan.startupCommandDelivery }
        : {}),
      ...(agent === 'command-code' && hasPrompt && promptDelivery === 'auto-submit'
        ? { initialAgentStatus: { agent, prompt: trimmedPrompt } }
        : {}),
      telemetry: {
        agent_kind: tuiAgentToAgentKind(agent),
        launch_source: launchSource ?? 'tab_bar_quick_launch',
        request_kind: 'new'
      }
    }
  })
  if (initialCwd?.trim()) {
    // Why: queue before mount so local, WSL, and SSH continuations preserve their subdirectory.
    store.queueTabInitialCwd(tab.id, initialCwd)
  }
  // Why: fire-and-forget the paste-after-ready delivery so callers keep the synchronous { tabId, startupPlan } signature.
  // Why: safe to call unconditionally — the helper short-circuits (no paste) for native-prefill agents already holding the draft.
  if (hasPrompt && promptDelivery === 'draft' && pasteDraftAfterLaunch === null) {
    // Why: the draft rode in on argv (Claude --prefill etc.), so no paste runs
    // and deliverLaunchPromptToAgentTab never seeds. Mirror it into chat here.
    seedNativeChatLaunchDraftForAgentTab({ tabId: tab.id, agent, text: trimmedPrompt })
  }
  if (pasteDraftAfterLaunch !== null) {
    const deliveryPromise = pasteAgentLaunchPromptOnceReady({
      worktreeId,
      tabId: tab.id,
      agent,
      content: pasteDraftAfterLaunch,
      submit: submitPastedPrompt,
      prompt: trimmedPrompt,
      ...(onPromptDelivered ? { onPromptDelivered } : {}),
      ...(onPromptDeliveryUnconfirmed ? { onPromptDeliveryUnconfirmed } : {})
    })
    if (promptDelivery === 'submit-after-ready') {
      promptDeliveryResult = deliveryPromise
    } else {
      void deliveryPromise.catch((error) =>
        console.error('Prompt delivery failed after launch', error)
      )
    }
  } else if (hasPrompt) {
    onPromptDelivered?.()
  }

  // Why: without setActiveTabType('terminal') an activated launch can stay hidden behind an editor.
  // Scoped to the launch's worktree so a floating launch leaves the main window's tab alone.
  if (activate !== false) {
    store.setActiveTabType('terminal', worktreeId)
  }

  // Why: persist tab-bar order so reconcileTabOrder doesn't fall back to terminals-first and jump the new tab to index 0.
  persistAgentLaunchTabOrder(worktreeId, tab.id)

  return {
    surface: { kind: 'local-terminal', tabId: tab.id },
    startupPlan,
    pasteDraftAfterLaunch: pasteDraftAfterLaunch !== null,
    ...(promptDeliveryResult ? { promptDeliveryResult } : {})
  }
}

export { launchAgentInNewTabInternal as launchAgentInNewTab }
