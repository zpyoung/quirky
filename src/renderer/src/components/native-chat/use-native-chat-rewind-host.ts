import { useCallback, type RefObject } from 'react'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { useStructuredAgentSessionRewindBlockedReason } from './StructuredAgentSessionStatusBridge'
import type { NativeChatRewindHost } from './use-native-chat-rewind'

/** What a pane hands its session's rewind: the host's in-doubt latch, its visibility, and where a
 *  returned message lands. `focusComposer` is the same focus the pane's other give-backs use. */
export function useNativeChatRewindHost(
  pane: {
    sessionId: string
    target: RuntimeClientTarget
    isVisible: boolean
    worktreeId: string | null
  },
  composerRef: RefObject<{ focus: () => boolean | void } | null>
): { rewindHost: NativeChatRewindHost; focusComposer: () => void } {
  const hostBlockedReason = useStructuredAgentSessionRewindBlockedReason(
    pane.sessionId,
    pane.target
  )
  const focusComposer = useCallback(() => {
    composerRef.current?.focus()
  }, [composerRef])
  const { worktreeId } = pane
  const fileRewindBlockedReason = useCallback(() => {
    const { openFiles, editorDrafts } = useAppStore.getState()
    if (!worktreeId) {
      return translate(
        'components.native-chat.rewind.workspaceNotConfirmed',
        "Quirky couldn't confirm which workspace files this chat uses."
      )
    }
    if (
      openFiles.some(
        (file) =>
          file.worktreeId === worktreeId && (file.isDirty || editorDrafts[file.id] !== undefined)
      )
    ) {
      return translate(
        'components.native-chat.rewind.unsavedWorkspaceFiles',
        'Save your open edits before rewinding workspace files, or rewind just the chat.'
      )
    }
    return undefined
  }, [worktreeId])
  return {
    rewindHost: {
      hostBlockedReason,
      onMessageReturned: focusComposer,
      isVisible: pane.isVisible,
      fileRewindBlockedReason
    },
    focusComposer
  }
}
