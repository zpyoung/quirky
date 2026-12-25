import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { traceAmount } from '../../../src/shared/trace-cost'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import {
  readMobileChatCost,
  type MobileChatCost,
  type MobileChatCostReport
} from './mobile-chat-cost-read'
import type { MobileNativeChatVisualSource } from './mobile-native-chat-visual-read'

type Loss = MobileChatCostReport['recentLosses'][number]
type Total = MobileChatCostReport['total']

function changeWords(t: Translate, { explanation }: Loss['cache']): string {
  if (typeof explanation !== 'string') {
    return explanation.unknown === 'same_start'
      ? t('session.chat.cost.changeUnknown', 'Unknown: nothing Quirky recorded had changed')
      : t('session.chat.cost.changeNotRecorded', 'Unknown: Quirky didn’t record what changed')
  }
  switch (explanation) {
    case 'model':
      return t('session.chat.cost.changeModel', 'The model changed')
    case 'tool_order':
      return t('session.chat.cost.changeToolOrder', 'The same tools were in another order')
    case 'tools':
      return t('session.chat.cost.changeTools', 'The tools changed')
    case 'system_time':
      return t(
        'session.chat.cost.changeSystemTime',
        'Only a date or time in the instructions changed'
      )
    case 'system':
      return t('session.chat.cost.changeSystem', 'The instructions changed')
    case 'pins':
      return t('session.chat.cost.changePins', 'The pinned context or project knowledge changed')
    case 'compaction':
      return t('session.chat.cost.changeCompaction', 'The chat was compacted')
    case 'conversation':
      return t('session.chat.cost.changeConversation', 'Earlier messages changed')
    default:
      return explanation
  }
}

function lossWords(t: Translate, { turn, cache }: Loss): string {
  const words = { change: changeWords(t, cache), tokens: cache.lost.toLocaleString() }
  return typeof turn === 'number'
    ? t('session.chat.cost.lossInTurn', 'Turn {{turn}}: {{tokens}} tokens. {{change}}', {
        ...words,
        turn
      })
    : t('session.chat.cost.loss', '{{tokens}} tokens. {{change}}', words)
}

function tokenWords(t: Translate, { tokens, cacheReadRatio }: Total): string[] {
  const unknown = t('session.chat.cost.unknown', 'unknown')
  const count = (sum: number | null) => sum?.toLocaleString() ?? unknown
  return [
    t('session.chat.cost.input', 'Input: {{tokens}} tokens', {
      tokens: count(tokens.input.tokens)
    }),
    typeof cacheReadRatio === 'number'
      ? t(
          'session.chat.cost.cacheReadShare',
          'Read from the provider’s cache: {{tokens}} tokens, {{share}}% of input',
          {
            tokens: count(tokens.cacheRead.tokens),
            share: Math.round(cacheReadRatio * 100)
          }
        )
      : t('session.chat.cost.cacheRead', 'Read from the provider’s cache: {{tokens}} tokens', {
          tokens: count(tokens.cacheRead.tokens)
        }),
    t('session.chat.cost.output', 'Output: {{tokens}} tokens', {
      tokens: count(tokens.output.tokens)
    })
  ]
}

function priceWords(t: Translate, { prices, unpriced }: Total): string[] {
  return [
    ...prices.map((price) => {
      const amount = traceAmount(price)
      if (price.basis.kind === 'charge') {
        return t('session.chat.cost.charged', 'Charged by the provider: {{amount}}', { amount })
      }
      const { name, version } = price.basis.table
      return t('session.chat.cost.estimated', 'Estimate from {{table}}: {{amount}}', {
        amount,
        table: typeof version === 'string' ? `${name} ${version}` : name
      })
    }),
    ...(unpriced.requests > 0
      ? [
          t(
            'session.chat.cost.unpriced',
            'Requests without a price: {{requests}} (tokens: {{tokens}})',
            {
              requests: unpriced.requests,
              tokens: unpriced.tokens?.toLocaleString() ?? t('session.chat.cost.unknown', 'unknown')
            }
          )
        ]
      : [])
  ]
}

function isTooLow({
  total,
  childrenNotReported,
  turnsPartlyCollected,
  coverage
}: MobileChatCostReport): boolean {
  const { input, output } = total.tokens
  return (
    input.unknownRequests + output.unknownRequests + childrenNotReported + turnsPartlyCollected >
      0 || coverage.refused + coverage.removed + coverage.missing > 0
  )
}

function costWords(t: Translate, cost: MobileChatCost | null): string[] {
  switch (cost?.status) {
    case undefined:
      return [t('session.chat.cost.loading', 'Loading costs…')]
    case 'older-host':
      return [
        t('session.chat.cost.olderHost', 'Update Quirky on this chat’s computer to see costs.')
      ]
    case 'failed':
      return [
        t(
          'session.chat.cost.failed',
          'Quirky couldn’t load the costs. Close this and open it again to retry.'
        )
      ]
    case 'not-observed':
      return [
        t(
          'session.chat.cost.notObserved',
          'Observe isn’t collecting this chat, so its costs aren’t known.'
        )
      ]
    case 'report': {
      const { report } = cost
      if (report.total.requests === 0) {
        return [
          t('session.chat.cost.none', 'Observe hasn’t collected a model request of this chat yet.')
        ]
      }
      return [
        t('session.chat.cost.requests', 'Model requests: {{number}}', {
          number: report.total.requests
        }),
        ...tokenWords(t, report.total),
        ...priceWords(t, report.total),
        ...(isTooLow(report)
          ? [
              t(
                'session.chat.cost.tooLow',
                'Some usage wasn’t reported or collected, so these sums can be too low.'
              )
            ]
          : []),
        ...(report.recentLosses.length > 0
          ? [
              t('session.chat.cost.losses', 'Input that wasn’t read from the cache again:'),
              ...report.recentLosses.map((loss) => lossWords(t, loss))
            ]
          : []),
        t(
          'session.chat.cost.note',
          'A change listed with a loss happened at the same time, which doesn’t prove it was the cause. Estimates aren’t what you’re billed.'
        )
      ]
    }
  }
}

/** What the chat cost and where prompt reuse was lost, read when it is shown. */
export function MobileNativeChatCost({
  source
}: {
  source: MobileNativeChatVisualSource
}): React.JSX.Element {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const { client, sessionId } = source
  const [cost, setCost] = useState<MobileChatCost | null>(null)
  useEffect(() => {
    let isShown = true
    void readMobileChatCost({ client, sessionId }).then((next) => {
      if (isShown) {
        setCost(next)
      }
    })
    return () => {
      isShown = false
    }
  }, [client, sessionId])
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.label}>
        {t('session.chat.cost.title', 'Cost and prompt reuse')}
      </Text>
      {costWords(t, cost).map((words, at) => (
        <Text key={`${at}:${words}`} style={styles.muted}>
          {words}
        </Text>
      ))}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  section: { gap: spacing.sm, paddingTop: spacing.sm },
  label: { color: colors.textPrimary, fontSize: typography.bodySize },
  muted: { color: colors.textSecondary, fontSize: typography.bodySize }
}))
