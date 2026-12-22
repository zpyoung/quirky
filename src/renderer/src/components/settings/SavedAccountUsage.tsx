import type { RateLimitState } from '../../../../shared/rate-limit-types'
import { InlineUsageBars } from '../status-bar/InlineProviderUsage'
import { formatPlanLabel } from '../status-bar/usage-roster-formatting'

export function SavedAccountUsage({
  state,
  provider,
  accountId,
  active
}: {
  state: RateLimitState | null
  provider: 'claude' | 'codex'
  accountId: string
  active: boolean
}): React.JSX.Element | null {
  if (!state) {
    return null
  }
  const target = provider === 'claude' ? state.claudeTarget : state.codexTarget
  const sameTarget = target?.runtime === 'host'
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
