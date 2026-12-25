import { toast } from 'sonner'
import {
  readChatReadingPosition,
  saveChatReadingPosition
} from '@/components/native-chat/native-chat-reading-position-store'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import type { CaptureWindowTarget } from '../../../shared/plugins/capture-draft'
import { openPluginPanelFromHost } from './ensure-plugin-tab'
import {
  activateStructuredAgentSessionTab,
  findStructuredAgentSessionTab
} from './structured-agent-session-tab-activation'
import { activateAndRevealWorkspace } from './worktree-activation'

const LOCAL_TARGET = { kind: 'local' } as const

function openChat({
  sessionId,
  part,
  workspaceId
}: Extract<CaptureWindowTarget, { kind: 'chat' }>): boolean {
  const worktreeId = workspaceId.replace(/^worktree:/, '')
  const tab = findStructuredAgentSessionTab(useAppStore.getState().unifiedTabsByWorktree, {
    workspaceId: worktreeId,
    sessionId,
    target: LOCAL_TARGET
  })
  const message = () =>
    part.kind === 'message'
      ? document.querySelector(`[data-chat-reply-item="${CSS.escape(part.id)}"]`)
      : null
  const before = readChatReadingPosition(sessionId)
  const position = { atBottom: false, anchorItemId: part.id, offsetPx: 0 } as const
  if (part.kind === 'message' && !message()) {
    // A chat that isn't on screen yet scrolls to its saved place when it opens.
    saveChatReadingPosition(sessionId, position)
  }
  const opened =
    tab !== null &&
    activateAndRevealWorkspace(worktreeId, {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      providesInitialSurface: true
    }) !== false &&
    activateStructuredAgentSessionTab({ worktreeId, tabId: tab.id, target: LOCAL_TARGET })
  if (!opened) {
    saveChatReadingPosition(sessionId, before ?? { atBottom: true })
    return false
  }
  // The frame after the one that lays the tab out, where the chat keeps itself at the bottom.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => message()?.scrollIntoView({ block: 'start' }))
  )
  return true
}

function openRecord({
  pluginKey,
  type,
  id,
  projectKey
}: Extract<CaptureWindowTarget, { kind: 'record' }>): boolean {
  const plugin = usePluginPanelsStore
    .getState()
    .plugins.find((candidate) => candidate.pluginKey === pluginKey)
  const slot = plugin?.slots?.find(({ location, panel }) => location === 'workspace' && panel)
  if (!slot?.panel) {
    return false
  }
  openPluginPanelFromHost(pluginKey, slot.panel, {
    slotId: slot.id,
    projectKey,
    resourceId: `${type}:${id}`
  })
  return true
}

/** Shows what a saved chat or a saved record of a plugin came from. Its host has checked it. */
export function openCaptureSource(target: CaptureWindowTarget): void {
  try {
    if (target.kind === 'chat' ? openChat(target) : openRecord(target)) {
      return
    }
  } catch {
    // Its plugin or project went away after the host's check.
  }
  toast.error(
    target.kind === 'chat'
      ? translate(
          'plugins.capture.chatClosed',
          "This chat isn't open in a tab. Open it from the workspace's session history."
        )
      : translate(
          'plugins.capture.openFailed',
          "Couldn't open this. Open a workspace and check that its plugin is on."
        )
  )
}
