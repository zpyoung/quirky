import { dispatchAppCommandWithResult } from '@/lib/app-command-dispatch'
import { ensureSimulatorTab } from '@/lib/ensure-simulator-tab'
import {
  isManualSimulatorLaunchPending,
  rememberPrelaunchedSimulatorSession
} from '@/lib/simulator-launch-coordination'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import { useAppStore } from '@/store'
import { selectWorktreeCreationSurfaceShown } from '@/lib/worktree-creation-surface'

export function registerContentCreationIpcBridge(
  unsubs: (() => void)[],
  isRuntimeEnvironmentActive: () => boolean
): void {
  const unsubscribeBrowserSplit = window.api.ui.onNewBrowserTabSplitRight?.((browserPageId) => {
    const state = useAppStore.getState()
    if (state.activeView !== 'terminal' || selectWorktreeCreationSurfaceShown(state)) {
      return
    }
    dispatchAppCommandWithResult('tab.newBrowserSplitRight', 'keyboard', {
      sourceBrowserPageId: browserPageId
    })
  })
  if (unsubscribeBrowserSplit) {
    unsubs.push(unsubscribeBrowserSplit)
  }

  const unsubscribeEmulatorAutoAttach = window.api.emulator?.onAutoAttach(
    ({ worktreeId, info }) => {
      if (isRuntimeEnvironmentActive()) {
        return
      }
      if (isManualSimulatorLaunchPending(worktreeId)) {
        // Why: manual launches pre-attach so the ready pane opens in the right split, not as a hidden tab in this group.
        rememberPrelaunchedSimulatorSession(worktreeId, info)
        return
      }
      ensureSimulatorTab(worktreeId, {
        surfacePane: false,
        executionHostId: LOCAL_EXECUTION_HOST_ID
      })
      // Why: watcher may detect a helper while a simulator tab is already mounted; push stream info so the pane updates without re-attach.
      window.setTimeout(() => {
        window.dispatchEvent(
          new CustomEvent('quirky:emulator-auto-attach', {
            detail: { worktreeId, info }
          })
        )
      }, 0)
    }
  )
  if (unsubscribeEmulatorAutoAttach) {
    unsubs.push(unsubscribeEmulatorAutoAttach)
  }

  const unsubscribeEmulatorPaneFocus = window.api.emulator?.onPaneFocus(({ worktreeId }) => {
    if (isRuntimeEnvironmentActive()) {
      return
    }
    ensureSimulatorTab(worktreeId, {
      surfacePane: true,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
  })
  if (unsubscribeEmulatorPaneFocus) {
    unsubs.push(unsubscribeEmulatorPaneFocus)
  }

  // Why: reply with the page ID so main can await registerGuest before returning to the CLI.
}
