import { useEffect, useState } from 'react'
import { BarChart3, Bot, Check, ChevronDown, Clock, GitPullRequest } from 'lucide-react'
import { z } from 'zod'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { StatsSummary } from '../../../../shared/process-stats-types'
import { useAppStore } from '../../store'
import { StatCard } from './StatCard'
import { ClaudeUsagePane } from './ClaudeUsagePane'
import { CodexUsagePane } from './CodexUsagePane'
import { GrokUsagePane } from './GrokUsagePane'
import { OpenCodeUsagePane } from './OpenCodeUsagePane'
import { MuseUsagePane } from './MuseUsagePane'
import { UsageOverviewPane } from './UsageOverviewPane'
import { RemoteTokenAnalytics } from './RemoteTokenAnalytics'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import { AgentIcon } from '@/lib/agent-catalog'
import { getIntlLocale, translate } from '@/i18n/i18n'
export { getStatsPaneSearchEntries } from './stats-search'

function formatDuration(ms: number): string {
  if (ms <= 0) {
    return '0m'
  }

  const totalMinutes = Math.floor(ms / 60_000)
  const totalHours = Math.floor(totalMinutes / 60)
  const totalDays = Math.floor(totalHours / 24)
  const remainingHours = totalHours % 24
  const remainingMinutes = totalMinutes % 60

  if (totalDays > 0) {
    return `${totalDays}d ${remainingHours}h`
  }
  if (totalHours > 0) {
    return `${totalHours}h ${remainingMinutes}m`
  }
  return `${totalMinutes}m`
}

function formatTrackingSince(timestamp: number | null): string {
  if (!timestamp) {
    return ''
  }
  const date = new Date(timestamp)
  return translate('auto.components.stats.StatsPane.trackingSince', 'Tracking since {{value0}}', {
    value0: date.toLocaleDateString(getIntlLocale(), {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    })
  })
}

type UsageTab = 'overview' | 'claude' | 'codex' | 'opencode' | 'muse' | 'grok'

const USAGE_ANALYTICS_OPTIONS = [
  {
    id: 'overview',
    get label() {
      return translate('auto.components.stats.StatsPane.b2cf4310ce', 'Overview')
    }
  },
  {
    id: 'claude',
    get label() {
      return translate('auto.components.stats.StatsPane.85457c02fe', 'Claude')
    }
  },
  {
    id: 'codex',
    get label() {
      return translate('auto.components.stats.StatsPane.7d26110cea', 'Codex')
    }
  },
  {
    id: 'opencode',
    get label() {
      return translate('auto.components.stats.StatsPane.1e696db2f6', 'OpenCode')
    }
  },
  {
    id: 'muse',
    get label() {
      return translate('auto.lib.agent.catalog.muse_label', 'Muse')
    }
  },
  {
    id: 'grok',
    get label() {
      return translate('auto.components.stats.StatsPane.grokUsageTab', 'Grok')
    }
  }
] as const satisfies readonly { id: UsageTab; label: string }[]

function UsageAnalyticsOptionIcon({ tab }: { tab: UsageTab }): React.JSX.Element {
  if (tab === 'overview') {
    return <BarChart3 className="size-3.5 text-muted-foreground" />
  }
  return <AgentIcon agent={tab} size={14} />
}

export function StatsPane(): React.JSX.Element {
  const summary = useAppStore((s) => s.statsSummary)
  const fetchStatsSummary = useAppStore((s) => s.fetchStatsSummary)
  const recordFeatureInteraction = useAppStore((s) => s.recordFeatureInteraction)
  const [activeUsageTab, setActiveUsageTab] = useState<UsageTab>('overview')
  const activeUsageOption =
    USAGE_ANALYTICS_OPTIONS.find((option) => option.id === activeUsageTab) ??
    USAGE_ANALYTICS_OPTIONS[0]

  useEffect(() => {
    recordFeatureInteraction('usage-tracking')
    void fetchStatsSummary()
  }, [fetchStatsSummary, recordFeatureInteraction])

  return (
    <div className="space-y-5">
      {summary ? <StatsSummaryCards summary={summary} /> : null}

      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-foreground">
            {translate('auto.components.stats.StatsPane.c79f073d4c', 'Usage Analytics')}
          </h3>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="usage-provider-select"
                aria-label={translate(
                  'auto.components.stats.StatsPane.42d3e0bdf7',
                  'Usage analytics provider: {{value0}}',
                  { value0: activeUsageOption.label }
                )}
                className="min-w-36 justify-between"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <UsageAnalyticsOptionIcon tab={activeUsageOption.id} />
                  <span className="truncate">{activeUsageOption.label}</span>
                </span>
                <ChevronDown className="ml-1 size-3.5 text-muted-foreground" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              {USAGE_ANALYTICS_OPTIONS.map((option) => (
                <DropdownMenuItem key={option.id} onSelect={() => setActiveUsageTab(option.id)}>
                  <span className="flex min-w-0 items-center gap-2">
                    <UsageAnalyticsOptionIcon tab={option.id} />
                    <span className="truncate">{option.label}</span>
                  </span>
                  <Check
                    className={`ml-auto size-3.5 ${
                      activeUsageTab === option.id ? 'opacity-100' : 'opacity-0'
                    }`}
                    aria-hidden
                  />
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* Why: the Stats section lives inside the scroll-tracked settings page. Keeping only the
            active panel mounted avoids hidden tab-content layout/focus churn that produced a visible
            vertical jitter below the usage card when switching disabled providers. */}
        <div>
          {activeUsageTab === 'overview' ? (
            <UsageOverviewPane />
          ) : activeUsageTab === 'claude' ? (
            <ClaudeUsagePane />
          ) : activeUsageTab === 'codex' ? (
            <CodexUsagePane />
          ) : activeUsageTab === 'opencode' ? (
            <OpenCodeUsagePane />
          ) : activeUsageTab === 'muse' ? (
            <MuseUsagePane />
          ) : (
            <GrokUsagePane />
          )}
        </div>
      </div>
    </div>
  )
}

function StatsSummaryCards({ summary }: { summary: StatsSummary }): React.JSX.Element {
  const trackingSince = formatTrackingSince(summary.firstEventAt)
  if (summary.totalAgentsSpawned === 0 && summary.totalPRsCreated === 0) {
    return (
      <div className="flex min-h-32 items-center justify-center rounded-lg border border-dashed border-border bg-card text-sm text-muted-foreground">
        {translate(
          'auto.components.stats.StatsPane.73ed07859c',
          'Start your first agent to begin tracking'
        )}
      </div>
    )
  }
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-3">
        <StatCard
          label={translate('auto.components.stats.StatsPane.9dbec9e675', 'Agents spawned')}
          value={summary.totalAgentsSpawned.toLocaleString()}
          icon={<Bot className="size-4" />}
        />
        <StatCard
          label={translate('auto.components.stats.StatsPane.1c96f433e2', 'Time agents worked')}
          value={formatDuration(summary.totalAgentTimeMs)}
          icon={<Clock className="size-4" />}
        />
        <StatCard
          label={translate('auto.components.stats.StatsPane.a58aba506f', 'PRs created')}
          value={summary.totalPRsCreated.toLocaleString()}
          icon={<GitPullRequest className="size-4" />}
        />
      </div>
      {trackingSince ? <p className="px-1 text-xs text-muted-foreground">{trackingSince}</p> : null}
    </div>
  )
}

const statsSummarySchema = z.object({
  totalAgentsSpawned: z.number(),
  totalPRsCreated: z.number(),
  totalAgentTimeMs: z.number(),
  firstEventAt: z.number().nullable()
})

type RemoteStatsScope = {
  environmentId: string
  hostName: string | undefined
}

export function RemoteStatsPane(scope: RemoteStatsScope): React.JSX.Element {
  const { environmentId } = scope
  // A saved id can point to a different host after re-pairing.
  const ownerKey = useAppStore((state) => {
    const host = state.runtimeEnvironments.find((entry) => entry.id === environmentId)
    const contact = state.runtimeStatusByEnvironmentId.get(environmentId)
    return `${environmentId}:${host?.pairingRevision ?? host?.createdAt}:${contact?.connectionGeneration}:${contact?.hostContactEpoch}`
  })
  return <RemoteStatsSnapshot key={ownerKey} {...scope} />
}

function RemoteStatsSnapshot({ environmentId, hostName }: RemoteStatsScope): React.JSX.Element {
  const [summary, setSummary] = useState<StatsSummary | null>()
  useEffect(() => {
    const request = new AbortController()
    void callRuntimeRpc<unknown>(
      { kind: 'environment', environmentId },
      'stats.summary',
      undefined,
      { signal: request.signal }
    ).then(
      (reply) => {
        if (!request.signal.aborted) {
          setSummary(statsSummarySchema.safeParse(reply).data ?? null)
        }
      },
      () => {
        if (!request.signal.aborted) {
          setSummary(null)
        }
      }
    )
    return () => request.abort()
  }, [environmentId])

  return (
    <div className="space-y-3">
      {hostName ? <p className="text-xs text-muted-foreground">{hostName}</p> : null}
      {summary ? (
        <StatsSummaryCards summary={summary} />
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          {summary === null
            ? translate(
                'auto.components.stats.StatsPane.remoteStatsUnavailable',
                'Stats are unavailable from this host.'
              )
            : translate(
                'auto.components.stats.StatsPane.remoteStatsLoading',
                'Reading host stats…'
              )}
        </p>
      )}
      <RemoteTokenAnalytics environmentId={environmentId} />
    </div>
  )
}
