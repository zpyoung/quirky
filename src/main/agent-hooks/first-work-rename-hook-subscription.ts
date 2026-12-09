import {
  maybeAutoRenameBranchOnFirstWork,
  type FirstWorkBranchRenameDeps
} from './first-work-branch-rename'
import { agentHookServer } from './server'

/** Arms first-work rename from the hook store itself, so headless serve and SSH hosts (no window) rename too. */
export function installFirstWorkRenameHookSubscription(
  deps: FirstWorkBranchRenameDeps
): () => void {
  return agentHookServer.subscribeEnrichedStatus((event) => {
    // Why: identity refreshes carry no turn, restored rows are history, and structured
    // sessions rename through their own seam (first-work-structured-session-rename).
    if (event.providerSessionOnly || event.restoredUnconfirmed || event.structuredHost) {
      return
    }
    void maybeAutoRenameBranchOnFirstWork(
      {
        paneKey: event.paneKey,
        tabId: event.tabId,
        worktreeId: event.worktreeId,
        state: event.payload.state,
        prompt: event.payload.prompt,
        assistantMessage: event.payload.lastAssistantMessage,
        isReplay: event.isReplay
      },
      deps
    )
  })
}
