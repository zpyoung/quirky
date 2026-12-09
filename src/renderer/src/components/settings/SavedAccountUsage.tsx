import type { RateLimitState } from '../../../../shared/rate-limit-types'
import { InlineUsageBars } from '../status-bar/InlineProviderUsage'
import { formatPlanLabel } from '../status-bar/usage-roster-formatting'
import type { ProviderAccountRuntimeView } from './provider-account-visibility'

export function SavedAccountUsage({
  state,
  provider,
  accountId,
  accountRuntime,
  active
}: {
  state: RateLimitState | null
  provider: 'claude' | 'codex'
  accountId: string
  accountRuntime: ProviderAccountRuntimeView
  active: boolean
}): React.JSX.Element | null {
  if (!state) {
    return null
  }
  const target = provider === 'claude' ? state.claudeTarget : state.codexTarget
  const sameTarget =
    target?.runtime === accountRuntime.runtime &&
    (target.wslDistro ?? null) === (accountRuntime.wslDistro ?? null)
  const previews =
    provider === 'claude' ? state.inactiveClaudeAccounts : state.inactiveCodexAccounts
  const preview = previews?.find((candidate) => candidate.accountId === accountId)
  const limits = active && sameTarget ? state[provider] : preview?.rateLimits
  if (!limits?.session && !limits?.weekly && !limits?.fableWeekly) {
    return null
  }
  const plan = formatPlanLabel(limits.planType)
  return (
    <div className="flex w-full items-center gap-2">
      {plan ? <span className="shrink-0 text-3xs text-muted-foreground">{plan}</span> : null}
      <InlineUsageBars
        limits={limits}
        isFetching={limits.status === 'fetching' || preview?.isFetching === true}
      />
    </div>
  )
}
