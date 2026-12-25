import { useMemo, useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import Svg, { Circle } from 'react-native-svg'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import {
  isAgentSessionContextClear,
  isNativeChatContextClear
} from '../../../src/shared/agent-session-context-clear'
import { nativeChatNoticeBlock } from '../../../src/shared/native-chat-notice'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { selectStructuredAgentContextUsage } from '../../../src/shared/structured-agent-session-context-usage'
import { BottomDrawer } from '../components/BottomDrawer'
import { MobileMarkdown } from '../components/MobileMarkdown'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { MobileNativeChatVisualSource } from './mobile-native-chat-visual-read'
import { MobileNativeChatCost } from './MobileNativeChatCost'
import { useMobileChatSelectionQuote } from './use-mobile-chat-selection-quote'

const RING_RADIUS = 8
const RING_LENGTH = 2 * Math.PI * RING_RADIUS

export function MobileNativeChatContextTools({
  items,
  messages,
  onQuote,
  onOpenFile,
  costSource = null
}: {
  items: readonly AgentJournalRenderItem[]
  messages: readonly NativeChatMessage[]
  onQuote?: (text: string) => void
  onOpenFile: (path: string) => void
  /** Null for a chat whose agent sends Observe no events. */
  costSource?: MobileNativeChatVisualSource | null
}) {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const [open, setOpen] = useState<'plan' | 'context' | null>(null)
  const quote = useMobileChatSelectionQuote(onQuote !== undefined)
  const usage = useMemo(() => selectStructuredAgentContextUsage(items), [items])
  const plan = useMemo(() => {
    for (let i = items.length - 1; i >= 0; i--) {
      const body = items[i]?.body
      if (isAgentSessionContextClear(body) || body?.kind === 'switch') {
        break
      }
      if (body?.kind === 'plan' && 'text' in body && typeof body.text === 'string' && body.text) {
        return body.text
      }
    }
    for (let i = messages.length - 1; i >= 0; i--) {
      const row = messages[i]
      if (row?.role !== 'system') {
        continue
      }
      const notice = nativeChatNoticeBlock(row.blocks)
      if (isNativeChatContextClear(row) || notice?.presentation === 'context-cleared') {
        break
      }
      if (notice?.presentation === 'plan-document') {
        return notice.text
      }
    }
    return null
  }, [items, messages])
  if (!plan && !usage && !quote) {
    return null
  }
  const contextLabel = usage
    ? t('session.chat.context.percent', 'Context {{percent}}%', { percent: usage.percentage })
    : ''
  return (
    <View style={styles.row}>
      {quote && onQuote ? (
        <Pressable accessibilityRole="button" onPress={() => onQuote(quote)} style={styles.button}>
          <Text style={styles.label}>
            {t('session.chat.quote.selected', 'Quote selected text')}
          </Text>
        </Pressable>
      ) : null}
      {plan ? (
        <Pressable accessibilityRole="button" onPress={() => setOpen('plan')} style={styles.button}>
          <Text style={styles.label}>{t('session.chat.plan.latest', 'Latest plan')}</Text>
        </Pressable>
      ) : null}
      {usage ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setOpen('context')}
          style={styles.button}
        >
          <Svg width={22} height={22} viewBox="0 0 22 22" accessible={false}>
            <Circle
              cx={11}
              cy={11}
              r={RING_RADIUS}
              fill="none"
              stroke={colors.textMuted}
              strokeWidth={2}
            />
            <Circle
              cx={11}
              cy={11}
              r={RING_RADIUS}
              fill="none"
              stroke={colors.accent}
              strokeWidth={2}
              strokeDasharray={[
                (RING_LENGTH * Math.min(100, Math.max(0, usage.percentage))) / 100,
                RING_LENGTH
              ]}
              transform="rotate(-90 11 11)"
            />
          </Svg>
          <Text style={styles.label}>{contextLabel}</Text>
        </Pressable>
      ) : null}
      <BottomDrawer
        visible={(open === 'plan' && Boolean(plan)) || (open === 'context' && Boolean(usage))}
        onClose={() => setOpen(null)}
      >
        <ScrollView style={styles.detail} contentContainerStyle={styles.detailContent}>
          {open === 'plan' && plan ? (
            <MobileMarkdown content={plan} onOpenFile={onOpenFile} rangeSelectable />
          ) : open === 'context' && usage ? (
            <>
              <Text style={styles.label}>{contextLabel}</Text>
              <Text style={styles.muted}>
                {usage.estimated
                  ? t('session.chat.context.estimated', 'About {{used}} of {{window}} tokens', {
                      used: usage.usedTokens.toLocaleString(),
                      window: usage.windowTokens.toLocaleString()
                    })
                  : t('session.chat.context.reported', '{{used}} of {{window}} tokens', {
                      used: usage.usedTokens.toLocaleString(),
                      window: usage.windowTokens.toLocaleString()
                    })}
              </Text>
              {usage.categories.map((category, index) => (
                <Text key={`${category.name}:${index}`} style={styles.muted}>
                  {category.deferred
                    ? t(
                        'session.chat.context.deferred',
                        '{{name}}: {{tokens}} tokens (on demand)',
                        { name: category.name, tokens: category.tokens.toLocaleString() }
                      )
                    : t('session.chat.context.category', '{{name}}: {{tokens}} tokens', {
                        name: category.name,
                        tokens: category.tokens.toLocaleString()
                      })}
                </Text>
              ))}
              {costSource ? <MobileNativeChatCost source={costSource} /> : null}
            </>
          ) : null}
        </ScrollView>
      </BottomDrawer>
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md, paddingHorizontal: spacing.md },
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.sm
  },
  label: { color: colors.textPrimary, fontSize: typography.bodySize },
  muted: { color: colors.textSecondary, fontSize: typography.bodySize },
  detail: { flexGrow: 0 },
  detailContent: { gap: spacing.sm, padding: spacing.md }
}))
