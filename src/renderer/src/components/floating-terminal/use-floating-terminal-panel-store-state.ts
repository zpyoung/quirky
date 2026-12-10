import { getClientCreationActionPolicy } from '@/lib/client-creation-action-policy'
import { useAppStore } from '@/store'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'

export function useFloatingTerminalPanelStoreState() {
  const floatingTerminalCwd = useAppStore((state) => state.settings?.floatingTerminalCwd ?? '')
  // The host-resolved floating directory; the geometry hook keeps it fresh.
  const cwd = useAppStore((state) => state.floatingWorkspacePath)
  const setFloatingWorkspacePath = useAppStore((state) => state.setFloatingWorkspacePath)
  const managedBrowserCreationEnabled = useAppStore(
    (state) =>
      getClientCreationActionPolicy(state, FLOATING_TERMINAL_WORKTREE_ID)['managed-browser']
        .state === 'enabled'
  )

  return {
    floatingTerminalCwd,
    cwd,
    setFloatingWorkspacePath,
    managedBrowserCreationEnabled
  }
}

export type FloatingTerminalPanelStoreState = ReturnType<typeof useFloatingTerminalPanelStoreState>
