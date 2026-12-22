import type { Store } from '../persistence'
import type { StatsCollector } from '../stats/collector'
import { registerGitHubAccountHandlers } from './github-account-handlers'
import { registerGitHubPRRefreshHandlers } from './github-pr-refresh-handlers'
import { registerGitHubWorkItemHandlers } from './github-work-item-handlers'

export function registerGitHubHandlers(store: Store, stats: StatsCollector): void {
  registerGitHubPRRefreshHandlers(store, stats)
  registerGitHubWorkItemHandlers(store)
  registerGitHubAccountHandlers()
}
