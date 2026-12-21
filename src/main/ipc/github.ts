import type { Store } from '../persistence'
import type { StatsCollector } from '../stats/collector'
import type { PRRefreshIssueLinker } from './github-pr-refresh-handlers'
import { registerGitHubAccountHandlers } from './github-account-handlers'
import { registerGitHubPRRefreshHandlers } from './github-pr-refresh-handlers'
import { registerGitHubWorkItemHandlers } from './github-work-item-handlers'

export function registerGitHubHandlers(
  store: Store,
  stats: StatsCollector,
  issues?: PRRefreshIssueLinker
): void {
  registerGitHubPRRefreshHandlers(store, stats, issues)
  registerGitHubWorkItemHandlers(store)
  registerGitHubAccountHandlers()
}
