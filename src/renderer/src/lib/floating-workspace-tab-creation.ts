import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/constants'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { showClientCreationActionError } from './client-creation-action-error'
import { extractIpcErrorMessage } from './ipc-error'
import { openDocumentInFloatingWorkspace } from './open-document-in-floating-workspace'

const worktreeId = FLOATING_TERMINAL_WORKTREE_ID

function focusedTarget() {
  return { worktreeId, groupId: useAppStore.getState().activeGroupIdByWorktree[worktreeId] }
}

export async function openFloatingWorkspaceDocument(
  groupId = focusedTarget().groupId
): Promise<void> {
  if (!useAppStore.getState().settings?.floatingTerminalEnabled) {
    return
  }
  try {
    const document = await window.api.app.pickFloatingMarkdownDocument()
    if (document && useAppStore.getState().settings?.floatingTerminalEnabled) {
      openDocumentInFloatingWorkspace(useAppStore.getState().openFile, document, {
        targetGroupId: groupId
      })
    }
  } catch (error) {
    toast.error(extractIpcErrorMessage(error, 'Failed to open markdown file.'))
  }
}

export const floatingTerminalCreateActions = {
  createFloatingTerminalTab: (): void => {
    if (!useAppStore.getState().settings?.floatingTerminalEnabled) {
      return
    }
    void useAppStore.getState().openNewTerminalTabInActiveWorkspace(focusedTarget())
  },
  createFloatingBrowserTab: (): void => {
    if (!useAppStore.getState().settings?.floatingTerminalEnabled) {
      return
    }
    void useAppStore
      .getState()
      .openNewBrowserTabInActiveWorkspace(focusedTarget())
      .catch(showClientCreationActionError)
  },
  createFloatingMarkdownTab: (): void => {
    if (!useAppStore.getState().settings?.floatingTerminalEnabled) {
      return
    }
    void useAppStore.getState().openNewMarkdownInActiveWorkspace(focusedTarget())
  },
  openFloatingMarkdownTab: (): void => {
    void openFloatingWorkspaceDocument()
  }
}
