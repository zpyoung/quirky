import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { resolveDefaultAgentForWorktreeNewTab } from '@/lib/agent-tab-shortcuts'
import { newAgentLaunchRequestId } from '@/lib/agent-launch-request-id'
import { launchAgentInNewTab } from '@/lib/launch-agent-in-new-tab'
import {
  chatLaunchRefusalText,
  launchChatInNewTab,
  type ChatLaunchRefusal,
  type LaunchChatInNewTabArgs,
  type LaunchChatResult
} from '@/lib/launch-chat-in-new-tab'
import { isTuiAgent } from '../../../../shared/tui-agent-config'

type ChatLaunchRefused = Extract<LaunchChatResult, { kind: 'refused' }>

export type ChatUnavailableDialogState = {
  /** What the user asked for, kept so Enable Chat can run it again without the caller. */
  request: LaunchChatInNewTabArgs
  /** `loading` is the support check an Enable Chat rerun waits on; `error` is an incompatible host. */
  status: 'default' | 'loading' | 'error'
}

const DIALOG_REASONS: readonly ChatLaunchRefusal[] = ['chat-disabled', 'runtime-capability']

let state: ChatUnavailableDialogState | null = null
const listeners = new Set<() => void>()

function publish(next: ChatUnavailableDialogState | null): void {
  state = next
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getChatUnavailableDialogState(): ChatUnavailableDialogState | null {
  return state
}

export function useChatUnavailableDialogState(): ChatUnavailableDialogState | null {
  return useSyncExternalStore(
    subscribe,
    getChatUnavailableDialogState,
    getChatUnavailableDialogState
  )
}

function statusForRefusal(reason: ChatLaunchRefusal): ChatUnavailableDialogState['status'] {
  return reason === 'runtime-capability' ? 'error' : 'default'
}

/** A focus intent is spent by the refusal, so a rerun captures its own. */
function withoutFocusIntent(request: LaunchChatInNewTabArgs): LaunchChatInNewTabArgs {
  const rest = { ...request }
  delete rest.focusIntent
  return rest
}

/**
 * Shows the New Chat choice for a refusal the user can act on, and the usual toast for the rest.
 * Never starts anything: every way forward is a button in the dialog.
 */
export function reportChatLaunchRefusal(
  result: ChatLaunchRefused,
  request: LaunchChatInNewTabArgs
): void {
  if (DIALOG_REASONS.includes(result.reason)) {
    publish({ request: withoutFocusIntent(request), status: statusForRefusal(result.reason) })
    return
  }
  toast.error(chatLaunchRefusalText(result.reason))
}

export function closeChatUnavailableDialog(): void {
  publish(null)
}

/** Turns Chat on when it is off, then reruns the original request. */
export async function enableChatAndRelaunch(): Promise<void> {
  const current = state
  if (!current || current.status === 'loading') {
    return
  }
  const asked: ChatUnavailableDialogState = { ...current, status: 'loading' }
  publish(asked)
  const { settings, updateSettings } = useAppStore.getState()
  if (settings?.chatPluginEnabled === false) {
    await updateSettings({ chatPluginEnabled: true })
  }
  if (state !== asked) {
    return
  }
  const result = await launchChatInNewTab(current.request)
  // The user closed the dialog or asked again while the host was being checked.
  if (state !== asked) {
    return
  }
  if (result.kind === 'opened') {
    publish(null)
  } else if (DIALOG_REASONS.includes(result.reason)) {
    publish({ ...current, status: statusForRefusal(result.reason) })
  } else {
    publish(null)
    toast.error(chatLaunchRefusalText(result.reason))
  }
}

/** The existing terminal launch, for the agent and workspace the refused request named. */
export async function startRefusedChatInTerminal(): Promise<void> {
  const current = state
  if (!current) {
    return
  }
  publish(null)
  const { request } = current
  const agent =
    request.engine !== undefined && isTuiAgent(request.engine)
      ? request.engine
      : await resolveDefaultAgentForWorktreeNewTab(useAppStore.getState, request.worktreeId)
  const result = agent
    ? launchAgentInNewTab({
        requestId: newAgentLaunchRequestId(),
        requestedSurface: 'terminal',
        agent,
        worktreeId: request.worktreeId,
        ...(request.selectedExecutionHostId
          ? { selectedExecutionHostId: request.selectedExecutionHostId }
          : {}),
        ...(request.launchOverrides ? { launchOverrides: request.launchOverrides } : {}),
        ...(request.groupId ? { groupId: request.groupId } : {}),
        ...(request.prompt !== undefined ? { prompt: request.prompt } : {}),
        ...(request.promptDelivery ? { promptDelivery: request.promptDelivery } : {}),
        ...(request.launchSource ? { launchSource: request.launchSource } : {}),
        ...(request.onPromptDelivered ? { onPromptDelivered: request.onPromptDelivered } : {}),
        ...(request.promptKeptByCaller ? { promptKeptByCaller: true as const } : {}),
        ...(request.activate === false ? { activate: false as const } : {})
      })
    : null
  if (!result) {
    toast.error(
      translate(
        'auto.components.Terminal.e57db40c11',
        'Could not build launch command for {{value0}}.',
        { value0: agent ?? 'agent' }
      )
    )
  }
}
