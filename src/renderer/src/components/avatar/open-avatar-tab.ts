import { useAppStore } from '@/store'
import { floatingWorkspaceUnavailableReason } from '@/lib/floating-workspace-availability'
import { requestAvatarWorkspaceFocus } from './avatar-workspace'

/** Reveals the pinned conversation without changing tools, splits, or the underlying page. */
export function openAvatarTab(): void {
  if (floatingWorkspaceUnavailableReason() !== null) {
    return
  }
  const store = useAppStore.getState()
  if (store.settings != null && store.settings.avatar?.enabled !== true) {
    return
  }
  requestAvatarWorkspaceFocus()
  store.setFloatingWorkspacePanelOpen(true)
}

/** Opens the full-page Rules view. */
export function openAvatarRules(): void {
  useAppStore.getState().setActiveView('avatar-rules')
}
