import {
  LOCAL_MODULE_TRANSITION_HOLD_MS,
  type LocalModuleTransitionRequest
} from '../../../shared/local-modules/transition'
import { formatShutdownCheckpointFailureReason } from '../../../shared/renderer-shutdown-events'
import {
  dirtyScopes,
  records as composerDrafts,
  unconfirmed
} from '../components/native-chat/native-chat-composer-draft-memory'
import {
  structuredAgentSessionSendOut,
  structuredAgentSessionsWithPendingSends
} from '../components/native-chat/structured-agent-session-pending-sends'
import { listCombinedDiffDrafts } from '../components/editor/combined-diff/remember-view/combined-diff-view-cache'
import { hasPendingWindowCloseWork } from '../components/window-close-request-coordinator'
import { useAppStore, type AppState } from '../store'
import {
  diffPersistedUIWriteFields,
  PERSISTED_UI_WRITE_BASELINE_FIELDS,
  persistedUIWriteFieldsToWireUpdate
} from '../store/slices/persisted-ui-write-baseline'
import { buildActiveViewUnloadPatch } from './active-view-persist'
import { preventUnloadAndScheduleShutdownCheckpointReset } from './shutdown-checkpoint-guard'
import { loadSessionCommitDrafts } from './source-control-commit-draft-session'
import { hasVisibleOverlay } from './visible-overlay'
import {
  buildWorkspaceSessionPayload,
  SESSION_RELEVANT_FIELDS,
  shouldPersistWorkspaceSession
} from './workspace-session'
import { buildWorkspaceSessionHostSnapshots } from './workspace-session-host-persistence'

type Entry = 'index' | 'popout' | 'space'
type TransitionHold = {
  id: string
  timer: ReturnType<typeof setTimeout>
  ready: boolean
  scope: LocalModuleTransitionRequest['scope']
  savedState: AppState | undefined
}

const HELD_INPUT_EVENTS = [
  'keydown',
  'beforeinput',
  'pointerdown',
  'mousedown',
  'click',
  'contextmenu',
  'drop',
  'paste',
  'cut',
  'submit'
]
const WORKSPACE_CHANGED = 'Workspace state changed during the checkpoint. Retry the switch.'

function hasInlineComposerDraft(): boolean {
  for (const element of document.querySelectorAll(
    'textarea:not([readonly]), .github-markdown-composer-editor, [data-editor-header-rename-input]'
  )) {
    if (
      element.closest('.xterm, .monaco-editor, [aria-hidden="true"]') ||
      element.getClientRects().length === 0
    ) {
      continue
    }
    if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) {
      if (element.value.length > 0) {
        return true
      }
    } else if (element.textContent || element.querySelector('img')) {
      return true
    }
  }
  return false
}

function hasUnsavedChatComposerDraft(): boolean {
  if (dirtyScopes.size > 0 || unconfirmed.size > 0) {
    return true
  }
  for (const draft of composerDrafts.values()) {
    if (draft.unsavedText && draft.unsavedText === draft.text) {
      return true
    }
  }
  return false
}

/**
 * Reports what would stop a renderer switch. The `drafts` scope reports only input a component
 * remount would lose; live terminals, agents, browser tabs and preference saves survive one.
 */
function collectBlockers(
  entry: Entry,
  state: AppState,
  composing: boolean,
  scope: LocalModuleTransitionRequest['scope']
): string[] {
  const draftsOnly = scope === 'drafts'
  const blockers: string[] = []
  if (
    hasVisibleOverlay({ ignoreMatches: '[role="menu"], [role="listbox"]', ignoreDismissed: true })
  ) {
    blockers.push('Finish the open dialog before switching renderers.')
  }
  if (composing) {
    blockers.push('Finish composing text before switching renderers.')
  }
  if (!draftsOnly && entry === 'popout' && document.querySelector('.xterm')) {
    blockers.push('Close the Dashboard terminal preview before switching renderers.')
  }
  if (!draftsOnly && entry === 'space' && state.workspaceSpaceScanning) {
    blockers.push('Wait for the Space scan to finish before switching renderers.')
  }
  // Auxiliary windows mirror the workspace; only the index owns its checkpoint and live tabs.
  if (entry !== 'index') {
    return blockers
  }

  if (!draftsOnly && (!shouldPersistWorkspaceSession(state) || !state.persistedUIReady)) {
    blockers.push(
      'The workspace or UI state is not ready to save. Wait for startup or resolve its error.'
    )
  }
  if (!draftsOnly && Object.keys(state.persistedUIWriteInFlightCounts).length > 0) {
    blockers.push('Wait for pending window preferences to save before switching renderers.')
  }
  if (
    state.openFiles.some((file) => file.isDirty) ||
    Object.keys(state.editorDrafts).length > 0 ||
    Object.keys(state.editorBufferKept).length > 0 ||
    listCombinedDiffDrafts().length > 0
  ) {
    blockers.push('Save or discard unsaved editor changes before switching renderers.')
  }
  if (hasPendingWindowCloseWork()) {
    blockers.push('Finish the window action or save unsaved settings before switching renderers.')
  }
  if (state.activeView !== 'settings' && hasInlineComposerDraft()) {
    blockers.push('Finish or clear the open editor or composer draft before switching renderers.')
  }
  const workspaceDraft = state.newWorkspaceDraft
  if (
    workspaceDraft &&
    (workspaceDraft.name ||
      workspaceDraft.note ||
      workspaceDraft.prompt ||
      workspaceDraft.attachments.length > 0 ||
      workspaceDraft.linkedWorkItem)
  ) {
    blockers.push('Finish or discard the new workspace draft before switching renderers.')
  }
  if (Object.values(loadSessionCommitDrafts()).some((draft) => draft.length > 0)) {
    blockers.push('Commit or clear unsaved commit messages before switching renderers.')
  }
  if (
    hasUnsavedChatComposerDraft() ||
    Object.keys(state.nativeChatLaunchDraftByTabId).length > 0 ||
    Object.keys(state.nativeChatLaunchPromptByTabId).length > 0
  ) {
    blockers.push(
      'Wait for chat drafts to save, or clear unsaved chat drafts before switching renderers.'
    )
  }
  if (draftsOnly) {
    return blockers
  }
  if (
    Object.values(state.ptyIdsByTabId).some((ids) => ids.length > 0) ||
    Object.values(state.tabsByWorktree).some((tabs) =>
      tabs.some((tab) => tab.ptyId !== null || tab.pendingActivationSpawn)
    ) ||
    Object.keys(state.pendingStartupByTabId).length > 0 ||
    Object.keys(state.pendingIssueCommandSplitByTabId).length > 0 ||
    Object.values(state.terminalPaneStartsByPaneKey).some(
      ({ status }) => status === 'starting' || status === 'resuming'
    ) ||
    Object.keys(state.unverifiedPtyLossTabIds).length > 0 ||
    Object.keys(state.pendingReconnectPtyIdByTabId).length > 0 ||
    Object.keys(state.deferredSshSessionIdsByTabId).length > 0
  ) {
    blockers.push(
      'Park or close live terminals and finish pending terminal launches before switching renderers.'
    )
  }
  if (
    Object.values(state.agentStatusByPaneKey).some(
      (agent) => agent.structuredHostOwned || (!agent.restoredUnconfirmed && agent.state !== 'done')
    ) ||
    Object.keys(state.automaticAgentResumeClaimsByTabId).length > 0 ||
    structuredAgentSessionsWithPendingSends().some(structuredAgentSessionSendOut)
  ) {
    blockers.push('Finish or park active agent sessions before switching renderers.')
  }
  if (
    Object.values(state.browserTabsByWorktree).some((tabs) => tabs.length > 0) ||
    Object.keys(state.remoteBrowserPageHandlesByPageId).length > 0
  ) {
    blockers.push(
      'Close browser tabs before switching renderers; reloading would discard live page contents.'
    )
  }
  return blockers
}

function workspaceStateChanged(saved: AppState | undefined, current: AppState): boolean {
  return (
    saved !== undefined &&
    saved !== current &&
    (saved.activeView !== current.activeView ||
      SESSION_RELEVANT_FIELDS.some((key) => saved[key] !== current[key]) ||
      PERSISTED_UI_WRITE_BASELINE_FIELDS.some((key) => saved[key] !== current[key]))
  )
}

export function installLocalModuleTransition(entry: Entry): () => void {
  const api = window.api
  const bridge = api?.localModules?.transition
  if (!bridge) {
    return () => {}
  }

  let compositionTarget: EventTarget | null = null
  let hold: TransitionHold | undefined
  const onCompositionStart = (event: Event): void => {
    compositionTarget = event.target
  }
  const onCompositionEnd = (): void => {
    compositionTarget = null
  }
  const blockInput = (event: Event): void => {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  const release = (): void => {
    if (!hold) {
      return
    }
    clearTimeout(hold.timer)
    hold = undefined
    for (const event of HELD_INPUT_EVENTS) {
      window.removeEventListener(event, blockInput, true)
    }
  }
  const blockersFor = (state: AppState, scope: LocalModuleTransitionRequest['scope']): string[] =>
    collectBlockers(
      entry,
      state,
      compositionTarget instanceof Node && compositionTarget.isConnected,
      scope
    )
  const onBeforeUnload = (event: BeforeUnloadEvent): void => {
    if (!hold) {
      return
    }
    const state = useAppStore.getState()
    if (
      !hold.ready ||
      workspaceStateChanged(hold.savedState, state) ||
      blockersFor(state, hold.scope).length > 0
    ) {
      preventUnloadAndScheduleShutdownCheckpointReset(event, window)
    }
  }
  const onRequest = async ({ id, phase, scope }: LocalModuleTransitionRequest): Promise<void> => {
    if (phase === 'release') {
      if (hold?.id === id) {
        release()
      }
      return
    }
    if (hold) {
      bridge.respond({ id, blockers: ['A renderer switch is already preparing this window.'] })
      return
    }
    let checkpoint: TransitionHold | undefined
    try {
      const state = useAppStore.getState()
      const blockers = blockersFor(state, scope)
      if (phase === 'inspect' || blockers.length > 0) {
        bridge.respond({ id, blockers })
        return
      }

      // Keep user input out while the durable write is pending, not while awaiting approval.
      checkpoint = {
        id,
        timer: setTimeout(release, LOCAL_MODULE_TRANSITION_HOLD_MS),
        ready: false,
        scope,
        savedState: entry === 'index' ? state : undefined
      }
      hold = checkpoint
      for (const event of HELD_INPUT_EVENTS) {
        window.addEventListener(event, blockInput, true)
      }
      if (entry === 'index') {
        const baseline = state.persistedUIWriteBaseline
        api.app.stageBeforeUnloadSync({
          sessions: buildWorkspaceSessionHostSnapshots(buildWorkspaceSessionPayload(state), state),
          ui: {
            ...buildActiveViewUnloadPatch(state),
            ...persistedUIWriteFieldsToWireUpdate(
              baseline ? diffPersistedUIWriteFields(state, baseline) : {}
            )
          }
        })
        await api.app.awaitBeforeUnloadCheckpoint()
      }
      if (hold !== checkpoint) {
        return
      }
      const current = useAppStore.getState()
      const lateBlockers = blockersFor(current, scope)
      if (workspaceStateChanged(checkpoint.savedState, current)) {
        lateBlockers.push(WORKSPACE_CHANGED)
      }
      if (lateBlockers.length > 0) {
        release()
      } else {
        checkpoint.ready = true
      }
      bridge.respond({ id, blockers: lateBlockers })
    } catch (error) {
      if (checkpoint && hold !== checkpoint) {
        return
      }
      release()
      bridge.respond({
        id,
        blockers: [
          `Could not protect window state: ${formatShutdownCheckpointFailureReason(error)}`.slice(
            0,
            512
          )
        ]
      })
    }
  }

  window.addEventListener('compositionstart', onCompositionStart, true)
  window.addEventListener('compositionend', onCompositionEnd, true)
  window.addEventListener('beforeunload', onBeforeUnload, true)
  const unsubscribe = bridge.onRequest((request) => {
    void onRequest(request)
  })
  return () => {
    unsubscribe()
    release()
    window.removeEventListener('compositionstart', onCompositionStart, true)
    window.removeEventListener('compositionend', onCompositionEnd, true)
    window.removeEventListener('beforeunload', onBeforeUnload, true)
  }
}
