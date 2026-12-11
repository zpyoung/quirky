import { useAppStore } from '@/store'
import { getExecutionHostIdForWorktree } from '@/lib/worktree-runtime-owner'
import { resolveSshWorkspaceBrowserRouteEligibility } from '@/lib/ssh-workspace-browser-route-eligibility'
import {
  openExistingLoopbackInSystemBrowser,
  openServerLoopbackInSystemBrowser,
  openSshLoopbackInSystemBrowser,
  type ExistingLoopbackRoute
} from '@/lib/server-port-forward-open'
import { isLoopbackBrowserUrl } from '../../../../../shared/loopback-browser-url'

/**
 * Opens a page's address in the system browser. A page routed through its SSH workspace's host, or
 * browsing from a paired server (`runtimeEnvironmentId`), has that machine's localhost, so its
 * loopback URLs open through a forward of the port instead of as this computer's own localhost.
 * Call only from a person's gesture: it may start a forward.
 */
export function openPageInSystemBrowser(
  url: string,
  page: { worktreeId: string; runtimeEnvironmentId?: string | null },
  admitted?: { route: ExistingLoopbackRoute | null; isCurrent: () => boolean }
): void {
  if (isLoopbackBrowserUrl(url)) {
    if (admitted) {
      if (!admitted.isCurrent()) {
        return
      }
      if (admitted.route) {
        void openExistingLoopbackInSystemBrowser(url, admitted.route, admitted.isCurrent)
        return
      }
      void window.api.shell.openUrl(url)
      return
    }
    if (page.runtimeEnvironmentId) {
      void openServerLoopbackInSystemBrowser(url, page.runtimeEnvironmentId, page.worktreeId)
      return
    }
    const state = useAppStore.getState()
    const eligibility = resolveSshWorkspaceBrowserRouteEligibility(
      getExecutionHostIdForWorktree(state, page.worktreeId),
      state.settings,
      state.runtimeEnvironments
    )
    if (eligibility?.eligible) {
      void openSshLoopbackInSystemBrowser(url, eligibility.targetId)
      return
    }
  }
  void window.api.shell.openUrl(url)
}
