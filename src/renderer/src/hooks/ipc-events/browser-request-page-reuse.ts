import type { BrowserPage } from '../../../../shared/browser-workspace-types'
import type {
  BrowserTabCreateRequest,
  BrowserTabFound
} from '../../../../shared/browser-tab-create-request'
import { browserLinkUrlIdentity } from '@/lib/browser-link-destination'
import { runtimeEnvironmentIdWithLegacyFallbackUnlessTwin } from '@/lib/worktree-runtime-owner'
import type { AppState } from '@/store/types'

/** The page a request already has: the one with its ID, else one that shows its address in any profile. */
export function findRequestedBrowserPage(
  state: AppState,
  worktreeId: string,
  { url, browserPageId }: Pick<BrowserTabCreateRequest, 'url' | 'browserPageId'>
): { found: Exclude<BrowserTabFound, 'opened'>; browserPageId?: string } {
  const address = browserLinkUrlIdentity(url)
  const shows = (page: BrowserPage): boolean =>
    address !== null && !page.docLocation && browserLinkUrlIdentity(page.url) === address
  const requested = Object.values(state.browserPagesByWorkspace)
    .flat()
    .find((page) => page.id === browserPageId)
  if (requested) {
    const here = requested.worktreeId === worktreeId && shows(requested)
    return { found: here ? 'reused' : 'elsewhere', browserPageId: requested.id }
  }
  const page = (state.browserTabsByWorktree[worktreeId] ?? [])
    .flatMap((tab) => state.browserPagesByWorkspace[tab.id] ?? [])
    .find((candidate) => shows(candidate) && isRenderedHere(state, worktreeId, candidate))
  return page ? { found: 'reused', browserPageId: page.id } : { found: 'none' }
}

/** Another runtime's page can use other logins, so its address says nothing about what it shows. */
function isRenderedHere(state: AppState, worktreeId: string, page: BrowserPage): boolean {
  const runtimeId =
    state.remoteBrowserPageHandlesByPageId[page.id]?.environmentId ??
    (page.browserRuntimeEnvironmentId === undefined
      ? runtimeEnvironmentIdWithLegacyFallbackUnlessTwin(state, worktreeId)
      : page.browserRuntimeEnvironmentId)
  return !runtimeId
}
