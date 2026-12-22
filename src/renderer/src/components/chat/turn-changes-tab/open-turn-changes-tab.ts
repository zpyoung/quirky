import { translate } from '@/i18n/i18n'
import type { EditorGet, EditorSet } from '@/store/slices/editor/types/editor-set-get'
import type { EditorSlice } from '@/store/slices/editor/types/editor-slice'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'

/** The turn a changes tab shows, and the host that holds it. */
export type TurnChangesTabSource = {
  target: RuntimeClientTarget
  sessionId: string
  turnId: string
}

export type OpenTurnChangesTabInput = TurnChangesTabSource & {
  worktreeId: string
  title?: string
}

export function createOpenTurnChangesTabAction(
  _set: EditorSet,
  get: EditorGet
): Pick<EditorSlice, 'openTurnChangesTab'> {
  return {
    openTurnChangesTab: ({ target, sessionId, turnId, worktreeId, title }) => {
      const environmentId = target.kind === 'environment' ? target.environmentId : null
      const filePath = `turn-changes:${JSON.stringify([environmentId, sessionId, turnId])}`
      const state = get()
      const openFileId = state.openFiles.find(
        (file) => file.filePath === filePath && file.worktreeId === worktreeId
      )?.id
      // Why: openFile only looks in the group it opens into, so name the group that has the tab.
      const openTab = state.unifiedTabsByWorktree?.[worktreeId]?.find(
        (tab) => tab.entityId === openFileId
      )
      state.openFile(
        {
          filePath,
          relativePath:
            title ?? translate('components.chat.turnChanges.title', 'Changed during this turn'),
          worktreeId,
          language: 'plaintext',
          mode: 'turn-changes',
          turnChanges: { target, sessionId, turnId },
          runtimeEnvironmentId: environmentId
        },
        { preview: false, ...(openTab ? { targetGroupId: openTab.groupId } : {}) }
      )
      if (openTab) {
        get().focusGroup?.(worktreeId, openTab.groupId)
      }
    }
  }
}
