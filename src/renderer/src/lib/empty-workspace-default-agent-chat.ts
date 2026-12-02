import { resolveNewChatEngine } from '../../../shared/chat-provider'
import { withTimeout } from '../../../shared/promise-timeout-fallback'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import {
  getAgentDetectionTargetKeyForWorktree,
  parseAgentDetectionTargetKey
} from '@/hooks/useAgentDetectionTarget'
import type { AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import {
  ensureDetectedAgentsForTarget,
  readDetectedAgentsForTarget
} from '@/lib/agent-detection-target-inventory'
import { openChatTab } from '@/lib/launch-chat-in-new-tab'
import { listRunnableChatEngines } from '@/lib/runnable-chat-engines'

// Why bounded: detection only decides chat vs shell, so a slow host must not hold the workspace empty.
const DEFAULT_CHAT_DETECTION_TIMEOUT_MS = 5_000

/**
 * The host whose agent list picks the default chat; undefined when the workspace opens a shell
 * whatever that list says. Shared by the wait and the open so they cannot drift.
 */
function defaultChatDetectionTarget(
  state: AppState,
  worktreeId: string
): AgentDetectionTarget | undefined {
  if (state.settings?.defaultAgentOpensChat !== true) {
    return undefined
  }
  // Why: an unresolved owner is an unknown host, not the local machine.
  return parseAgentDetectionTargetKey(getAgentDetectionTargetKeyForWorktree(state, worktreeId))
}

/** True when the default chat could open here but the workspace host's agent list has not loaded. */
export function emptyWorkspaceDefaultChatAwaitsDetection(worktreeId: string): boolean {
  const state = useAppStore.getState()
  const target = defaultChatDetectionTarget(state, worktreeId)
  return target !== undefined && readDetectedAgentsForTarget(state, target) === null
}

/** Loads the workspace host's agent list; resolves on success, failure, or timeout. */
export async function loadEmptyWorkspaceDefaultChatDetection(worktreeId: string): Promise<void> {
  const state = useAppStore.getState()
  const target = defaultChatDetectionTarget(state, worktreeId)
  if (!target) {
    return
  }
  await withTimeout(
    ensureDetectedAgentsForTarget(state, target),
    DEFAULT_CHAT_DETECTION_TIMEOUT_MS,
    []
  )
}

/**
 * When Chat is the user's default agent, an empty workspace opens a chat instead of a bare shell.
 * Null means nothing opened and the caller seeds the shell; so does `seedShell` when the chat is
 * refused or fails to start, since nobody asked for an agent's terminal.
 */
export function openDefaultAgentChatInEmptyWorkspace(
  worktreeId: string,
  seedShell: () => boolean
): { primaryTabId: string | null } | null {
  const state = useAppStore.getState()
  const target = defaultChatDetectionTarget(state, worktreeId)
  if (!target || readDetectedAgentsForTarget(state, target) === null) {
    return null
  }
  // No user gesture: opening this empty workspace is the one action this chat serves.
  const result = openChatTab(
    { worktreeId, launchSource: 'unknown', pendingActivationSpawn: true },
    resolveNewChatEngine({
      settings: state.settings ?? {},
      available: listRunnableChatEngines(state, worktreeId)
    })
  )
  if (result.kind === 'refused') {
    return null
  }
  void result.launch.structuredSettlement?.then((settlement) => {
    if (settlement.kind === 'failed') {
      seedShell()
    }
  })
  return { primaryTabId: result.tabId }
}
