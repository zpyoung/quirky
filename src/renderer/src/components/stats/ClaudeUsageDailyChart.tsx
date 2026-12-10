import type { ClaudeUsageDailyPoint } from '../../../../shared/claude-usage-types'
import { translate } from '@/i18n/i18n'
import { UsageDailyTokenChart } from './UsageDailyTokenChart'

export function ClaudeUsageDailyChart({
  daily
}: {
  daily: ClaudeUsageDailyPoint[]
}): React.JSX.Element {
  return (
    <UsageDailyTokenChart
      daily={daily}
      title={translate('auto.components.stats.ClaudeUsageDailyChart.c9f7cd30e9', 'Daily usage')}
      description={translate(
        'auto.components.stats.ClaudeUsageDailyChart.059945f71d',
        'Input, output, cache read, and cache write totals by day.'
      )}
      series={[
        {
          key: 'input',
          label: translate('auto.components.stats.ClaudeUsageDailyChart.d7fb787e6b', 'Input'),
          color: 'bg-chart-1',
          tokens: (entry) => entry.inputTokens
        },
        {
          key: 'output',
          label: translate('auto.components.stats.ClaudeUsageDailyChart.7d2efeff5e', 'Output'),
          color: 'bg-chart-3',
          tokens: (entry) => entry.outputTokens
        },
        {
          key: 'cache-read',
          label: translate('auto.components.stats.ClaudeUsageDailyChart.61c58f8976', 'Cache read'),
          color: 'bg-chart-4',
          tokens: (entry) => entry.cacheReadTokens
        },
        {
          key: 'cache-write',
          label: translate('auto.components.stats.ClaudeUsageDailyChart.2a6360c7cb', 'Cache write'),
          color: 'bg-chart-2',
          tokens: (entry) => entry.cacheWriteTokens
        }
      ]}
    />
  )
}
