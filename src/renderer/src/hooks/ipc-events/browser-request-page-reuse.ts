import type { BrowserPage } from '../../../../shared/browser-workspace-types'
import type {
  BrowserTabCreateRequest,
  BrowserTabFound
} from '../../../../shared/browser-tab-create-request'
import { browserLinkUrlIdentity, browserPageRuntimeId } from '@/lib/browser-link-destination'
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
  const worktreeRuntimeId = runtimeEnvironmentIdWithLegacyFallbackUnlessTwin(state, worktreeId)
  // Another runtime's page can use other logins, so its address says nothing about what it shows.
  const isRenderedHere = (candidate: BrowserPage): boolean =>
    !browserPageRuntimeId(state, candidate, worktreeRuntimeId)
  const page = (state.browserTabsByWorktree[worktreeId] ?? [])
    .flatMap((tab) => state.browserPagesByWorkspace[tab.id] ?? [])
    .find((candidate) => shows(candidate) && isRenderedHere(candidate))
  return page ? { found: 'reused', browserPageId: page.id } : { found: 'none' }
}
