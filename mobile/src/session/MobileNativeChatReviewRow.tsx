import { CheckCircle2, ExternalLink, GitPullRequest, XCircle } from 'lucide-react-native'
import { Pressable, Text } from 'react-native'
import { chatReviewNoticeUrl, type ChatReviewNotice } from '../../../src/shared/native-chat-review'
import { openExternalLink } from '../platform/external-link'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { scaledType } from './mobile-native-chat-message-styles'

export function MobileNativeChatReviewRow({
  notice,
  fontScale
}: {
  notice: ChatReviewNotice
  fontScale: number
}): React.JSX.Element {
  useMobileColorScheme()
  const number = notice.review.number
  const label =
    notice.kind === 'opened'
      ? notice.review.provider === 'gitlab'
        ? `Merge request !${number} opened`
        : `Pull request #${number} opened`
      : `CI ${notice.verdict} for #${number} (${notice.head.slice(0, 7)})`
  const Icon =
    notice.kind === 'opened' ? GitPullRequest : notice.verdict === 'passed' ? CheckCircle2 : XCircle
  const text = notice.kind === 'opened' && notice.title ? `${label}: ${notice.title}` : label
  return (
    <Pressable
      accessibilityRole="link"
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      onPress={() => openExternalLink(chatReviewNoticeUrl(notice))}
    >
      <Icon size={14 * fontScale} color={colors.textSecondary} />
      <Text style={[styles.label, scaledType(typography.bodySize, fontScale)]}>{text}</Text>
      <ExternalLink size={12 * fontScale} color={colors.textMuted} />
    </Pressable>
  )
}

const styles = themedStyleSheet(() => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.sm,
    borderRadius: radii.row,
    minHeight: 36
  },
  pressed: { backgroundColor: colors.bgRaised },
  label: { flex: 1, color: colors.textSecondary }
}))
