import { useEffect, useRef } from 'react'
import { Platform, Text, View } from 'react-native'
import type { ViewAnswering } from '../../../../src/shared/view-spec/view-answering'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useAccessibilityAnnouncer } from '../../platform/accessibility-announcer'
import { colors, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { scaledType } from '../mobile-native-chat-message-styles'
import { WorkflowButton } from '../workflows/WorkflowFields'
import { decisionStatusWords } from './mobile-decision-words'

/** Speaks each change where the platform has no live region of its own. */
function useSpokenOnChange(words: string): void {
  const announce = useAccessibilityAnnouncer()
  const said = useRef(words)
  useEffect(() => {
    if (said.current === words) {
      return
    }
    said.current = words
    if (Platform.OS === 'ios' && words !== '') {
      void announce(words)
    }
  }, [announce, words])
}

/** Where answering the decision stands, and the way on from there. */
export function MobileDecisionStatus({
  answering,
  fontScale
}: {
  answering: ViewAnswering
  fontScale: number
}): React.JSX.Element {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const { phase, refusal, problemIds, review, askAgain } = answering
  const words = decisionStatusWords(answering, t)
  useSpokenOnChange(words.join(' '))
  const attention =
    refusal !== null ||
    problemIds.size > 0 ||
    phase.kind === 'review' ||
    phase.kind === 'unconfirmed'
  return (
    <View style={styles.status}>
      <View accessibilityLiveRegion="polite">
        {words.map((line) => (
          <Text
            key={line}
            style={[
              styles.words,
              attention && styles.attention,
              scaledType(typography.metaSize, fontScale)
            ]}
          >
            {line}
          </Text>
        ))}
      </View>
      {phase.kind === 'review' ? (
        <View style={styles.ways}>
          <WorkflowButton
            label={
              phase.edited
                ? t('session.decision.keepAnswers', 'Continue with my answers')
                : t('session.decision.continue', 'Continue')
            }
            variant="primary"
            disabled={false}
            fontScale={fontScale}
            onPress={() => review(true)}
          />
          {phase.edited ? (
            <WorkflowButton
              label={t('session.decision.startOver', 'Start over')}
              disabled={false}
              fontScale={fontScale}
              onPress={() => review(false)}
            />
          ) : null}
        </View>
      ) : null}
      {phase.kind === 'unconfirmed' ? (
        <View style={styles.ways}>
          <WorkflowButton
            label={t('session.decision.tryAgain', 'Try again')}
            disabled={askAgain === null}
            fontScale={fontScale}
            onPress={() => askAgain?.()}
          />
        </View>
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  status: { gap: spacing.sm },
  words: { color: colors.textSecondary },
  attention: { color: colors.statusAmber },
  // wraps, so large text stacks the buttons instead of clipping them
  ways: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }
}))
