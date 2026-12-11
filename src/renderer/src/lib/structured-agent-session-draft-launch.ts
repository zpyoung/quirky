import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import { isTuiAgent } from '../../../shared/tui-agent-config'
import { useAppStore } from '@/store'
import {
  deleteNativeChatComposerDraft,
  readNativeChatComposerDraft,
  structuredAgentSessionDraftScopeKey,
  updateNativeChatComposerDraft
} from '@/components/native-chat/native-chat-composer-draft-store'
import { adoptAgentSessionLaunchVerdict } from '@/lib/agent-session-launch-plan'
import { newAgentLaunchRequestId } from '@/lib/agent-launch-request-id'
import {
  cancelStructuredAgentLaunch,
  relaunchFailedStructuredAgentSessionForMessage,
  restoreStructuredDraftLaunch
} from '@/lib/structured-agent-session-launch'
import { addStructuredLaunchCaller } from '@/lib/structured-agent-session-launch-callers'
import { openStructuredAgentSessionProvisionalTab } from '@/lib/structured-agent-session-launch-surface'
import { stageStructuredLaunchPrompt } from '@/lib/structured-agent-session-launch-prompt'
import { trackStructuredLaunchPromptOutcome } from '@/lib/structured-agent-session-launch-prompt-outcome'
import { releaseStructuredLaunchCreateGate } from '@/lib/structured-agent-session-launch-registry'
import type { StructuredAgentSessionSendInput } from '@/components/native-chat/structured-agent-session-send-slot'
import type { StructuredAgentLaunchReceipt } from './structured-agent-session-launch-recovery'

/**
 * Sends a draft chat's first message: the text goes into the create as its first message, then the
 * create is released. Images can't ride the create, so they only release it and stay in the
 * composer to be sent once the chat exists. A draft whose launch already failed before its first
 * send is relaunched first, so this send is what creates the chat. False when nothing was taken
 * from the composer.
 */
export function sendStructuredDraftFirstMessage(args: {
  worktreeId: string
  sessionId: string
  text: string
  withImages: boolean
  onAdmitted?: StructuredAgentSessionSendInput['onAdmitted']
}): boolean {
  const { worktreeId, sessionId, text, withImages } = args
  const state = restoreStructuredDraftLaunch(worktreeId, sessionId)
  if (!state) {
    return false
  }
  relaunchFailedStructuredAgentSessionForMessage(worktreeId, sessionId)
  const takesText = !withImages && text.trim().length > 0
  if (takesText) {
    const caller = addStructuredLaunchCaller({
      group: state.callers,
      launchResult: state.promise,
      target: state.intent.target,
      options: { requestId: newAgentLaunchRequestId(), prompt: text },
      stagedPrompt: stageStructuredLaunchPrompt(sessionId, text, { onAdmitted: args.onAdmitted })
    })
    trackStructuredLaunchPromptOutcome(state, caller)
  }
  releaseStructuredLaunchCreateGate(sessionId)
  return takesText
}

/**
 * Creates a draft chat with no first message, for a caller that acts on the chat once it exists,
 * such as a brainstorm or ping. Null when the chat is not an unsent draft.
 */
export function releaseStructuredDraftLaunch(
  worktreeId: string,
  sessionId: string,
  options?: { requireAtRest: true }
): Promise<StructuredAgentLaunchReceipt> | null {
  const state = restoreStructuredDraftLaunch(worktreeId, sessionId)
  if (!state || state.cancelled || state.intent.worktreeId !== worktreeId) {
    return null
  }
  relaunchFailedStructuredAgentSessionForMessage(worktreeId, sessionId)
  if (options?.requireAtRest) {
    state.intent.requireAtRestCreate = true
  }
  return releaseStructuredLaunchCreateGate(sessionId) ? state.promise : null
}

/**
 * Moves an unsent draft chat to another engine. The draft's launch is abandoned, which is safe
 * because no host record exists yet, and a new draft launch for the engine takes its tab's place
 * in the same group, keeping what was typed. Null when the chat is not an unsent draft.
 */
export function switchStructuredDraftEngine(args: {
  worktreeId: string
  sessionId: string
  engine: StructuredAgentId
}): { sessionId: string } | null {
  const { worktreeId, sessionId, engine } = args
  if (!isTuiAgent(engine)) {
    return null
  }
  const state = restoreStructuredDraftLaunch(worktreeId, sessionId)
  const before = useAppStore.getState()
  const tab = (before.unifiedTabsByWorktree[worktreeId] ?? []).find(
    (candidate) => candidate.contentType === 'agent-session' && candidate.entityId === sessionId
  )
  if (!state || !tab || state.intent.agent === engine) {
    return null
  }
  const { executionHostId } = state.intent
  const group = (before.groupsByWorktree[worktreeId] ?? []).find(
    (entry) => entry.id === tab.groupId
  )
  const foreground =
    before.activeWorktreeId === worktreeId &&
    before.activeGroupIdByWorktree[worktreeId] === tab.groupId &&
    group?.activeTabId === tab.id
  const typed = readNativeChatComposerDraft(structuredAgentSessionDraftScopeKey(sessionId))
  const plan = adoptAgentSessionLaunchVerdict({
    route: 'structured-native-chat',
    requestedSurface: 'chat',
    draft: true,
    requestId: newAgentLaunchRequestId(),
    agent: engine,
    worktreeId,
    executionHostId
  })
  cancelStructuredAgentLaunch(worktreeId, sessionId)
  const handle = plan.begin({ activate: false })
  if (!handle) {
    return null
  }
  const replacement = openStructuredAgentSessionProvisionalTab({
    worktreeId,
    executionHostId: handle.executionHostId,
    sessionId: handle.sessionId,
    agent: engine,
    targetGroupId: tab.groupId,
    afterTabId: tab.id,
    activate: foreground
  })
  const newScope = structuredAgentSessionDraftScopeKey(handle.sessionId)
  if (typed.text !== '' || typed.images.length > 0) {
    updateNativeChatComposerDraft(
      newScope,
      {
        text: typed.text,
        document: typed.document,
        images: typed.images,
        ...(typed.owner ? { owner: typed.owner } : {})
      },
      'immediate'
    )
  }
  deleteNativeChatComposerDraft(structuredAgentSessionDraftScopeKey(sessionId))
  const placed = useAppStore.getState()
  if (tab.customLabel !== null) {
    placed.setTabCustomTitle(replacement.id, tab.customLabel, { recordInteraction: false })
  }
  if (tab.color !== null) {
    placed.setTabColor(replacement.id, tab.color, { recordInteraction: false })
  }
  if (tab.isPinned) {
    placed.pinTab(replacement.id, { recordInteraction: false })
  }
  placed.closeUnifiedTab(tab.id, { recordInteraction: false })
  return { sessionId: handle.sessionId }
}
