import { createWebRuntimeSessionTerminalResult } from '@/runtime/web-runtime-terminal-create-operation'
import { webTerminalPlacementParentTabId } from '@/runtime/web-session-terminal-placement'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import {
  createWebRuntimeAgentSessionTerminal,
  createWebRuntimeAgentSessionTerminalWithLaunchDraft,
  type createWebRuntimeSessionTerminal
} from '@/runtime/web-runtime-terminal-creation'
import type { AgentStartupPlan } from '@/lib/tui-agent-startup'
import type { Tab } from '../../../shared/tab-types'
import type { TuiAgent } from '../../../shared/tui-agent'
import type { AgentPromptDelivery } from '../../../shared/agent-session-host-authority'
import { translate } from '@/i18n/i18n'
import { toAgentLaunchPreferencesWithOptionValues } from '../../../shared/fork-automation-launch-settings/agent-launch-preferences-with-option-values'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
import { AGENT_LAUNCH_OVERRIDES_RUNTIME_CAPABILITY } from '../../../shared/protocol-version'
import { toWebTerminalSurfaceTabId } from '../../../shared/terminal-surface-id'
import type { AgentTerminalLaunchCompletion } from './structured-agent-session-launch-admission'
import type { SessionOptionValue } from '../../../shared/native-chat-session-options'
import { AGENT_LAUNCH_PICKER_RUNTIME_CAPABILITY } from '../../../shared/agent-launch-picker-defaults'

/**
 * Launch an agent terminal on the web runtime host instead of a local tab.
 *
 * Why: paired web tabs are host-owned, so this path never creates a local tab
 * (callers return tabId: null).
 */
export async function launchAgentInWebHostTab(args: {
  agent: TuiAgent
  worktreeId: string
  environmentId: string | null
  groupId?: string
  cwd?: string | null
  startupPlan: AgentStartupPlan
  prompt: string
  promptDelivery: 'auto-submit' | 'draft' | 'submit-after-ready'
  pastePromptAfterReady: string | null
  submitPastedPrompt: boolean
  agentArgs?: string | null
  useLaunchOverrides?: boolean
  pickerOptions?: Record<string, SessionOptionValue>
  viewMode?: Tab['viewMode']
  /** False opens the host's tab without selecting it. */
  activate?: boolean
  onPromptDelivered?: () => void
}): Promise<{ delivered: boolean; failureNotified: boolean } & AgentTerminalLaunchCompletion> {
  const {
    agent,
    worktreeId,
    environmentId,
    groupId,
    cwd,
    startupPlan,
    prompt,
    promptDelivery,
    pastePromptAfterReady,
    submitPastedPrompt,
    agentArgs,
    useLaunchOverrides,
    viewMode,
    onPromptDelivered
  } = args
  const hasPrompt = prompt.length > 0
  const requirePickerSupport = args.pickerOptions !== undefined
  const includeOptionValues =
    requirePickerSupport ||
    (useLaunchOverrides === true &&
      (environmentId === null ||
        (await runtimeEnvironmentSupportsCapability(
          environmentId,
          AGENT_LAUNCH_OVERRIDES_RUNTIME_CAPABILITY
        ).catch(() => false))))
  const launchPreferences = toAgentLaunchPreferencesWithOptionValues(
    args.pickerOptions ?? startupPlan.sessionOptions,
    { includeOptionValues }
  )
  const structuredPromptDelivery: AgentPromptDelivery =
    promptDelivery === 'draft' ? 'draft' : 'auto-submit'
  const launch = {
    worktreeId,
    environmentId,
    targetGroupId: groupId,
    activate: args.activate !== false,
    ...(!hasPrompt && args.activate === false ? { selectWorktree: false } : {}),
    ...(cwd?.trim() ? { cwd } : {}),
    ...(viewMode ? { viewMode } : {}),
    agentSessionKind: 'fresh',
    ...(requirePickerSupport
      ? {
          hostAuthorityCapability: AGENT_LAUNCH_PICKER_RUNTIME_CAPABILITY,
          requireHostAuthority: true as const
        }
      : useLaunchOverrides
        ? { hostAuthorityCapability: AGENT_LAUNCH_OVERRIDES_RUNTIME_CAPABILITY }
        : {}),
    ...(hasPrompt
      ? {
          launchAgent: agent,
          command: startupPlan.launchCommand,
          ...(startupPlan.env ? { env: startupPlan.env } : {}),
          launchConfig: startupPlan.launchConfig,
          ...(startupPlan.startupCommandDelivery
            ? { startupCommandDelivery: startupPlan.startupCommandDelivery }
            : {})
        }
      : { agent }),
    ...(hasPrompt && pastePromptAfterReady === null ? { prompt } : {}),
    ...(hasPrompt && pastePromptAfterReady === null
      ? { promptDelivery: structuredPromptDelivery }
      : {}),
    ...(agentArgs !== undefined ? { agentArgs } : {}),
    ...(launchPreferences ? { launchPreferences } : {})
  } as const

  const handleCreation = ({
    outcome,
    promptDelivered,
    hostTabId
  }: {
    outcome: Awaited<ReturnType<typeof createWebRuntimeSessionTerminal>>
    promptDelivered: boolean
    hostTabId?: string
  }): { delivered: boolean; failureNotified: boolean } & AgentTerminalLaunchCompletion => {
    if (outcome.status === 'failed') {
      toast.error(
        outcome.message ||
          translate(
            'auto.lib.launch.agent.in.new.tab.11cce5cc77',
            'Could not launch {{value0}} in a new terminal.',
            { value0: agent }
          )
      )
      return { delivered: false, failureNotified: true, outcome }
    }
    if (args.activate !== false) {
      useAppStore.getState().setActiveTabType('terminal', worktreeId)
    }
    if (hasPrompt && promptDelivered) {
      onPromptDelivered?.()
    }
    return {
      delivered: promptDelivered,
      failureNotified: false,
      outcome,
      ...(hostTabId
        ? { tabId: toWebTerminalSurfaceTabId(webTerminalPlacementParentTabId(hostTabId)) }
        : {})
    }
  }

  if (pastePromptAfterReady !== null) {
    return createWebRuntimeAgentSessionTerminal({
      ...launch,
      agent,
      promptAfterReady: pastePromptAfterReady,
      submitPrompt: submitPastedPrompt,
      forcePromptPaste: true
    }).then(handleCreation)
  }
  if (hasPrompt && promptDelivery === 'draft') {
    // Why: the draft rode in on the launch command, so no paste runs and
    // nothing else seeds the chat-composer copy for this host class.
    return createWebRuntimeAgentSessionTerminalWithLaunchDraft({
      ...launch,
      agent,
      launchDraft: prompt
    }).then((outcome) => handleCreation({ outcome, promptDelivered: outcome.status === 'created' }))
  }
  return createWebRuntimeSessionTerminalResult(launch).then((created) =>
    handleCreation({
      ...created,
      promptDelivered: created.outcome.status === 'created' && hasPrompt
    })
  )
}
