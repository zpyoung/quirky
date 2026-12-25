import type { Repo } from '../../shared/repo-types'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import type { AutomationUsageLookupInput } from '../claude-usage/claude-usage-automation-attribution'
import type { AutomationSessionUsage } from './provider-session-cost'

export const USAGE_UTILITY_PROCESS_NAME = 'Quirky Usage Backend'
export const USAGE_SERVICE_ENTRY_FILENAME = 'usage-service-entry.js'
export const USAGE_SERVICE_PROTOCOL = 1
export const USAGE_PROCESS_IDLE_MS = 2 * 60_000
export const USAGE_PROCESS_START_MS = 30_000
export const USAGE_PROCESS_STOP_MS = 15_000

export const USAGE_PROVIDERS = ['claudeUsage', 'codexUsage', 'openCodeUsage', 'museUsage'] as const
export const USAGE_QUERY_METHODS = [
  'getScanState',
  'setEnabled',
  'refresh',
  'getSnapshot',
  'getSummary',
  'getDaily',
  'getBreakdown',
  'getRecentSessions'
] as const
export type UsageProvider = (typeof USAGE_PROVIDERS)[number]
export type UsageQuery = (typeof USAGE_QUERY_METHODS)[number]

export type UsageServiceEndpoint = {
  call(method: string, params?: unknown): Promise<unknown>
  stop(): Promise<void>
}

export type AutomationUsageClient = {
  getAutomationRunUsage(input: AutomationUsageLookupInput): Promise<AutomationSessionUsage>
}

export function automationUsageClient(
  endpoint: UsageServiceEndpoint,
  provider: 'claudeUsage' | 'codexUsage'
): AutomationUsageClient {
  return {
    async getAutomationRunUsage(input) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the typed usage provider answers this private method.
      return (await endpoint.call(
        `${provider}:getAutomationRunUsage`,
        input
      )) as AutomationSessionUsage
    }
  }
}

export type UsageBootstrap = {
  protocol: typeof USAGE_SERVICE_PROTOCOL
  userDataPath: string
  appPath: string
  version: string
  isPackaged: boolean
}

export type UsageCatalog = {
  repos: Repo[]
  worktreeMeta: Record<string, WorktreeMeta>
}

type UsageFailure = { type: 'failure'; id: number; error: string }

export type UsageDesktopMessage =
  | { type: 'call'; id: number; method: string; params: unknown }
  | { type: 'catalog'; id: number; catalog: UsageCatalog }
  | { type: 'profileDirs'; id: number; dirs: string[] }
  | UsageFailure
  | { type: 'stop' }

export type UsageProcessMessage =
  | { type: 'ready'; protocol: typeof USAGE_SERVICE_PROTOCOL }
  | { type: 'startupFailed'; error: string }
  | { type: 'result'; id: number; value: unknown }
  | UsageFailure
  | { type: 'readCatalog' | 'readProfileDirs'; id: number }
