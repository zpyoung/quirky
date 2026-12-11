import { useEffect, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { subscribeRuntimeHostContactRegained } from '@/runtime/runtime-host-contact-regained'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/structured-agent-session-host-capability'
import {
  STATS_TOKEN_ANALYTICS_RUNTIME_CAPABILITY,
  StatsTokenAnalyticsSchema,
  type StatsTokenAnalytics
} from '../../../../shared/stats-token-analytics'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../shared/tui-agent-display-names'
import { formatUsageCost, formatUsageTokens } from './usage-overview-model'

export function RemoteTokenAnalytics({ environmentId }: { environmentId: string }) {
  const capability = useStructuredAgentSessionHostCapabilityState(
    { kind: 'environment', environmentId },
    STATS_TOKEN_ANALYTICS_RUNTIME_CAPABILITY
  )
  const [analytics, setAnalytics] = useState<StatsTokenAnalytics | null>()
  useEffect(() => {
    if (capability !== 'supported') {
      return
    }
    let request: AbortController | undefined
    const refresh = (): void => {
      request?.abort()
      const controller = new AbortController()
      request = controller
      void callRuntimeRpc<unknown>(
        { kind: 'environment', environmentId },
        'stats.tokenAnalytics',
        undefined,
        { signal: controller.signal }
      ).then(
        (result) => {
          if (!controller.signal.aborted) {
            setAnalytics(StatsTokenAnalyticsSchema.safeParse(result).data ?? null)
          }
        },
        () => {
          if (!controller.signal.aborted) {
            setAnalytics(null)
          }
        }
      )
    }
    refresh()
    const unsubscribe = subscribeRuntimeHostContactRegained(environmentId, refresh)
    return () => {
      unsubscribe()
      request?.abort()
    }
  }, [capability, environmentId])

  if (capability !== 'supported' || !analytics) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {capability === 'unsupported'
          ? translate(
              'stats.tokenAnalytics.updateHost',
              'Update Quirky on this host to view token analytics.'
            )
          : analytics === null
            ? translate(
                'stats.tokenAnalytics.unavailable',
                'Token analytics are unavailable from this host.'
              )
            : translate('stats.tokenAnalytics.loading', 'Reading host token analytics…')}
      </p>
    )
  }

  return (
    <section className="space-y-2 rounded-lg border p-3">
      <h3 className="text-sm font-medium">
        {translate('stats.tokenAnalytics.heading', 'Workspace token usage (last 30 days)')}
      </h3>
      <ul className="space-y-1 text-sm">
        {analytics.map(({ agent, sessions, tokens, estimatedCostUsd }) => (
          <li key={agent} className="flex justify-between gap-2">
            <span>{TUI_AGENT_DISPLAY_NAMES[agent]}</span>
            <span className="text-right tabular-nums text-muted-foreground">
              {translate(
                'stats.tokenAnalytics.details',
                '{{tokens}} tokens · {{sessions}} sessions · {{cost}}',
                {
                  tokens: formatUsageTokens(tokens),
                  sessions: sessions.toLocaleString(),
                  cost: formatUsageCost(estimatedCostUsd)
                }
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
