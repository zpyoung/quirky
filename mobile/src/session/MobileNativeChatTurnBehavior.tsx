import { useContext, useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { BehaviorReviewState } from '../../../src/shared/behavior-review/behavior-review'
import { followBehaviorReview } from '../../../src/shared/behavior-review/follow-behavior-review'
import { INLINE_TEXT_SELECTION } from '../components/inline-text-selection'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileNativeChatDisclosure } from './mobile-native-chat-disclosure-store'
import { MobileNativeChatItemSourceContext } from './mobile-native-chat-item-read'
import { scaledType } from './mobile-native-chat-message-styles'
import { readMobileTurnBehavior } from './mobile-native-chat-turn-behavior-read'
import type { MobileTurnChanges } from './mobile-native-chat-turn-changes'

/**
 * What a turn's changes do to the code's behavior, in the host's own words. Nothing is drawn against
 * an older host, or where this phone may not use the analyzer.
 */
export function MobileNativeChatTurnBehavior({
  changes: { turnId, fromTree, toTree },
  disclosureKey,
  fontScale
}: {
  changes: MobileTurnChanges
  disclosureKey: string
  fontScale: number
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const source = useContext(MobileNativeChatItemSourceContext)
  const [open, setOpen] = useMobileNativeChatDisclosure(disclosureKey, false)
  const [answer, setAnswer] = useState<{ of: string; state: BehaviorReviewState } | null>(null)
  const [retries, setRetries] = useState(0)
  const client = source?.turnBehavior ? source.client : null
  const sessionId = source?.sessionId
  const of = JSON.stringify([sessionId, turnId, fromTree, toTree])
  useEffect(() => {
    if (!client || sessionId === undefined) {
      return
    }
    const pair = fromTree && toTree ? { fromTree, toTree } : null
    return followBehaviorReview(
      (ask) => readMobileTurnBehavior({ client, sessionId }, { turnId, pair }, ask),
      { start: open, retry: retries > 0 },
      (state) => setAnswer({ of, state })
    )
  }, [client, fromTree, of, open, retries, sessionId, toTree, turnId])
  const state = client && answer?.of === of ? answer.state : null
  if (state === null || (state.state === 'unavailable' && state.reason === 'not-enabled')) {
    return null
  }
  const note = [styles.note, scaledType(typography.metaSize, fontScale)]
  const failed = state.state === 'unavailable' && state.reason === 'failed'
  if (state.state === 'unavailable' && !failed) {
    return (
      <Text style={note}>
        {t('session.turnBehavior.unavailable', "Behavioral changes can't be shown for this turn.")}
      </Text>
    )
  }
  if (state.state === 'building') {
    return <Text style={note}>{t('session.turnBehavior.comparing', 'Comparing behavior')}</Text>
  }
  const count = state.state === 'ready' ? state.review.changes.length + state.review.omitted : null
  return (
    <View>
      <Pressable
        style={({ pressed }) => [styles.toggle, pressed && styles.pressed]}
        onPress={() => {
          setOpen(failed || !open)
          if (failed) {
            setRetries((times) => times + 1)
          }
        }}
        accessibilityRole="button"
        accessibilityState={failed ? {} : { expanded: open }}
      >
        <Text style={[styles.toggleText, scaledType(typography.bodySize, fontScale)]}>
          {failed
            ? t('session.turnBehavior.checkAgain', "Couldn't compare behavior. Check again")
            : count === null
              ? t('session.turnBehavior.check', 'Check behavior')
              : count === 1
                ? t('session.turnBehavior.countOne', '{{count}} behavioral change', { count })
                : t('session.turnBehavior.countMany', '{{count}} behavioral changes', { count })}
        </Text>
      </Pressable>
      {open && state.state === 'ready' ? (
        <Text
          selectable={INLINE_TEXT_SELECTION}
          style={[styles.summary, scaledType(typography.metaSize, fontScale)]}
        >
          {state.summary}
        </Text>
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  note: { color: colors.textMuted },
  toggle: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start', minWidth: 44 },
  toggleText: { color: colors.textSecondary, fontWeight: '600' },
  pressed: { opacity: 0.6 },
  summary: { color: colors.textPrimary, paddingBottom: spacing.sm }
}))
