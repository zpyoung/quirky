import type { CodexUsageDailyPoint } from '../../../../shared/codex-usage-types'
import { translate } from '@/i18n/i18n'
import { UsageDailyTokenChart } from './UsageDailyTokenChart'

export function CodexUsageDailyChart({
  daily,
  reasoningSeparate = false
}: {
  daily: CodexUsageDailyPoint[]
  reasoningSeparate?: boolean
}): React.JSX.Element {
  return (
    <UsageDailyTokenChart
      daily={daily}
      title={translate('auto.components.stats.CodexUsageDailyChart.609aa96e8b', 'Daily usage')}
      description={translate(
        'auto.components.stats.CodexUsageDailyChart.c756cda6a8',
        'Input, cached input, output, and reasoning totals by day.'
      )}
      total={(entry) => entry.totalTokens}
      series={[
        {
          key: 'input',
          label: translate('auto.components.stats.CodexUsageDailyChart.99a91d3143', 'Input'),
          color: 'bg-chart-1',
          tokens: (entry) => Math.max(0, entry.inputTokens - entry.cachedInputTokens)
        },
        {
          key: 'output',
          label: translate('auto.components.stats.CodexUsageDailyChart.7b596a88b2', 'Output'),
          color: 'bg-chart-3',
          tokens: (entry) =>
            reasoningSeparate
              ? entry.outputTokens
              : Math.max(0, entry.outputTokens - entry.reasoningOutputTokens)
        },
        {
          key: 'cached-input',
          label: translate('auto.components.stats.CodexUsageDailyChart.c646e1783c', 'Cached input'),
          color: 'bg-chart-4',
          tokens: (entry) => entry.cachedInputTokens
        },
        {
          key: 'reasoning',
          label: translate('auto.components.stats.CodexUsageDailyChart.1e6f62d7e3', 'Reasoning'),
          color: 'bg-chart-2',
          tokens: (entry) =>
            reasoningSeparate
              ? entry.reasoningOutputTokens
              : Math.min(entry.reasoningOutputTokens, entry.outputTokens)
        }
      ]}
    />
  )
}
