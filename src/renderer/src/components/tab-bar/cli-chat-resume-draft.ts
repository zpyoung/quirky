import {
  clearNativeChatComposerDraftIfUnchanged,
  nativeChatComposerDraftWriteSettled,
  readNativeChatComposerDraft,
  structuredAgentSessionDraftScopeKey,
  updateNativeChatComposerDraft
} from '../native-chat/native-chat-composer-draft-store'
import type { CliChatResumeSource } from './cli-chat-resume-source'
import type { NativeChatComposerDraft as Draft } from '../native-chat/native-chat-composer-draft-storage'
import { useAppStore } from '@/store'
import { isTerminalLeafId, makePaneKey, parsePaneKey } from '../../../../shared/stable-pane-id'
import { cliConversationRowsShareAgent } from '../../../../shared/structured-agent-cli-conversation-adoption'

// The record itself is the revision. Restored, replaced and externally edited text is not attested.
const dockDraftSources = new WeakMap<Draft, CliChatResumeSource>()

export type CliChatResumeDraft = { source: CliChatResumeSource; value: Draft }

export function attestCliChatResumeDraft(source: CliChatResumeSource): void {
  const draft = readNativeChatComposerDraft(source.paneKey)
  if (source.ptyId && draft.text.trim() && draft.images.length === 0) {
    dockDraftSources.set(draft, source)
  }
}

export function invalidateCliChatResumeDraft(paneKey: string): void {
  dockDraftSources.delete(readNativeChatComposerDraft(paneKey))
}

function matches(source: CliChatResumeSource, draft: Draft): boolean {
  const recorded = dockDraftSources.get(draft)
  return (
    !!recorded &&
    recorded.ptyId === source.ptyId &&
    recorded.paneKey === source.paneKey &&
    recorded.hostPaneKey === source.hostPaneKey &&
    recorded.executionHostId === source.executionHostId &&
    recorded.workspaceId === source.workspaceId &&
    recorded.agent === source.agent &&
    recorded.providerSessionId === source.providerSessionId
  )
}

export function captureCliChatResumeDraft(
  source: CliChatResumeSource
): CliChatResumeDraft | undefined {
  const draft = readNativeChatComposerDraft(source.paneKey)
  return matches(source, draft) ? { source, value: draft } : undefined
}

export function captureHistoryResumeDraft(
  target: Pick<
    CliChatResumeSource,
    'executionHostId' | 'workspaceId' | 'agent' | 'providerSessionId'
  >
): CliChatResumeDraft | undefined {
  const state = useAppStore.getState()
  let found: CliChatResumeDraft | undefined
  for (const tab of state.tabsByWorktree?.[target.workspaceId] ?? []) {
    for (const [leafId, ptyId] of Object.entries(
      state.terminalLayoutsByTabId[tab.id]?.ptyIdsByLeafId ?? {}
    )) {
      if (!isTerminalLeafId(leafId)) {
        continue
      }
      const value = readNativeChatComposerDraft(makePaneKey(tab.id, leafId))
      const source = dockDraftSources.get(value)
      if (
        source?.ptyId === ptyId &&
        source.workspaceId === target.workspaceId &&
        source.executionHostId === target.executionHostId &&
        source.providerSessionId === target.providerSessionId &&
        cliConversationRowsShareAgent(source.agent, target.agent)
      ) {
        if (found) {
          return undefined
        }
        found = { source, value }
      }
    }
  }
  return found
}

export async function transferCliChatResumeDraft(
  { source, value: draft }: CliChatResumeDraft,
  sessionId: string
): Promise<void> {
  const pane = parsePaneKey(source.paneKey)
  if (
    !pane ||
    useAppStore.getState().terminalLayoutsByTabId[pane.tabId]?.ptyIdsByLeafId?.[pane.leafId] !==
      source.ptyId ||
    readNativeChatComposerDraft(source.paneKey) !== draft ||
    !matches(source, draft)
  ) {
    return
  }
  const destination = structuredAgentSessionDraftScopeKey(sessionId)
  const existing = readNativeChatComposerDraft(destination)
  if (existing.text || existing.images.length > 0) {
    return
  }
  updateNativeChatComposerDraft(
    destination,
    {
      text: draft.text,
      owner: { workspaceId: source.workspaceId, executionHostId: source.executionHostId }
    },
    'immediate'
  )
  if (
    (await nativeChatComposerDraftWriteSettled(destination)) &&
    useAppStore.getState().terminalLayoutsByTabId[pane.tabId]?.ptyIdsByLeafId?.[pane.leafId] ===
      source.ptyId &&
    readNativeChatComposerDraft(source.paneKey) === draft &&
    matches(source, draft)
  ) {
    clearNativeChatComposerDraftIfUnchanged(source.paneKey, draft)
  }
}
