import { useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { BehaviorReviewState } from '../../../src/shared/behavior-review/behavior-review'
import {
  followBehaviorReview,
  type BehaviorReviewReader
} from '../../../src/shared/behavior-review/follow-behavior-review'
import { withoutRequirements } from '../../../src/shared/behavior-review/requirement-text'
import { INLINE_TEXT_SELECTION } from '../components/inline-text-selection'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { scaledType } from './mobile-native-chat-message-styles'

/**
 * How code behaves differently between two versions, in the host's own words. Nothing is drawn while
 * the host hasn't answered, or where this phone may not use the analyzer.
 */
export function MobileBehaviorSummary<State extends BehaviorReviewState>({
  of,
  read,
  open,
  setOpen,
  fontScale = 1,
  unavailable,
  notesOf,
  after
}: {
  /** Names the versions on screen; an answer about others is dropped. */
  of: string
  /** Null for a host that can't compare. */
  read: BehaviorReviewReader<State> | null
  open: boolean
  setOpen: (open: boolean) => void
  fontScale?: number
  unavailable: string
  /** What the reader has to know about these versions. */
  notesOf?: (state: State) => readonly string[]
  /** Where the reader can go on from an open summary. */
  after?: (state: Extract<BehaviorReviewState, { state: 'ready' }>) => React.ReactNode
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const [answer, setAnswer] = useState<{ of: string; state: State } | null>(null)
  const [retries, setRetries] = useState(0)
  useEffect(
    () =>
      read
        ? followBehaviorReview(
            read,
            { start: open, retry: retries > 0 },
            (state) => setAnswer({ of, state }),
            () =>
              setAnswer((known) => known && { ...known, state: withoutRequirements(known.state) })
          )
        : undefined,
    [of, open, read, retries]
  )
  const state = read && answer?.of === of ? answer.state : null
  if (state === null || (state.state === 'unavailable' && state.reason === 'not-enabled')) {
    return null
  }
  const note = [styles.note, scaledType(typography.metaSize, fontScale)]
  const failed = state.state === 'unavailable' && state.reason === 'failed'
  if (state.state === 'unavailable' && !failed) {
    return <Text style={note}>{unavailable}</Text>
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
      {notesOf?.(state).map((words) => (
        <Text key={words} style={note}>
          {words}
        </Text>
      ))}
      {open && state.state === 'ready' ? (
        <Text
          selectable={INLINE_TEXT_SELECTION}
          style={[styles.summary, scaledType(typography.metaSize, fontScale)]}
        >
          {state.summary}
        </Text>
      ) : null}
      {open && state.state === 'ready' ? after?.(state) : null}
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
