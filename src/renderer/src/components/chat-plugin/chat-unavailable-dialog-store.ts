import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { newAgentLaunchRequestId } from '@/lib/agent-launch-request-id'
import { launchAgentInNewTab } from '@/lib/launch-agent-in-new-tab'
import type { TuiAgent } from '../../../../shared/tui-agent'
import {
  chatLaunchRefusalText,
  launchChatInNewTab,
  type ChatLaunchRefusal,
  type LaunchChatInNewTabArgs,
  type LaunchChatResult
} from '@/lib/launch-chat-in-new-tab'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'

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
  let result: LaunchChatResult
  try {
    const { settings, updateSettingsOrThrow } = useAppStore.getState()
    if (settings?.chatPluginEnabled === false) {
      await updateSettingsOrThrow({ chatPluginEnabled: true })
    }
    if (state !== asked) {
      return
    }
    result = await launchChatInNewTab(current.request)
  } catch (err) {
    if (state === asked) {
      publish(current)
    }
    toast.error(
      translate('components.chatPlugin.plugins.updateFailed', 'Couldn’t update Chat: {{reason}}', {
        reason: err instanceof Error ? err.message : String(err)
      })
    )
    return
  }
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

/** The agent the refused Chat request would have opened, so the terminal start matches it. */
async function resolveRefusedChatAgent(request: LaunchChatInNewTabArgs): Promise<TuiAgent | null> {
  if (request.engine !== undefined) {
    return isTuiAgent(request.engine) ? request.engine : null
  }
  // lazy: the engine resolution chain pulls in the agent catalog, which every importer of this store would otherwise load
  const [{ loadDetectedAgentsForWorktree }, { listRunnableChatEngines }, { resolveNewChatEngine }] =
    await Promise.all([
      import('@/lib/agent-detection-target-inventory'),
      import('@/lib/runnable-chat-engines'),
      import('../../../../shared/chat-provider')
    ])
  const app = useAppStore.getState()
  const detected = await loadDetectedAgentsForWorktree(app, request.worktreeId)
  const { engine } = resolveNewChatEngine({
    settings: app.settings ?? {},
    available: listRunnableChatEngines(app, request.worktreeId, detected)
  })
  return engine !== null && isTuiAgent(engine) ? engine : null
}

async function resolveDefaultAgent(worktreeId: string): Promise<TuiAgent | null> {
  const { resolveDefaultAgentForWorktreeNewTab } = await import('@/lib/agent-tab-shortcuts')
  return resolveDefaultAgentForWorktreeNewTab(useAppStore.getState, worktreeId)
}

/** The existing terminal launch, for the agent and workspace the refused request named. */
export async function startRefusedChatInTerminal(): Promise<void> {
  const current = state
  // A rerun is already deciding this request; starting a terminal too would run it twice.
  if (!current || current.status === 'loading' || current.request.engine === PI_BOLT_AGENT_ID) {
    return
  }
  publish(null)
  const { request } = current
  const refusedAgent = await resolveRefusedChatAgent(request)
  const agent = refusedAgent ?? (await resolveDefaultAgent(request.worktreeId))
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
