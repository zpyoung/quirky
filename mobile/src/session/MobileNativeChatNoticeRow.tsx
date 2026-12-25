import { StyleSheet, Text, View } from 'react-native'
import { AlertCircle, AlertTriangle, Info } from 'lucide-react-native'
import { AGENT_SESSION_HOST_STATUS_COPY } from '../../../src/shared/agent-session-host-status-rows'
import { describeCompactionTokens } from '../../../src/shared/agent-session-compaction'
import {
  NATIVE_CHAT_NOTICE_COPY,
  nativeChatNoticeBlock,
  nativeChatNoticeLook,
  type NativeChatNoticeTone
} from '../../../src/shared/native-chat-notice'
import { isTextBlock, type NativeChatBlock } from '../../../src/shared/native-chat-types'
import { readChatReviewNotice } from '../../../src/shared/native-chat-review'
import { MobileNativeChatReviewRow } from './MobileNativeChatReviewRow'
import { MobileVerificationChecklistCard } from './MobileVerificationChecklistCard'
import {
  AVATAR_HOST_NOTE_PRESENTATION,
  AVATAR_REFRESHED_LABEL,
  AVATAR_REFRESHED_PRESENTATION
} from '../avatar/avatar-refresh-transcript'
import { usageLimitLineText } from '../../../src/shared/agent-session-usage-limit-words'
import { MobileMarkdown } from '../components/MobileMarkdown'
import { INLINE_TEXT_SELECTION } from '../components/inline-text-selection'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { MONO_SIZE, TEXT_SIZE, scaledType } from './mobile-native-chat-message-styles'

function toneColor(tone: NativeChatNoticeTone): string {
  return { warning: colors.statusAmber, error: colors.statusRed, notice: colors.textMuted }[tone]
}

function NoticeDivider({ label }: { label: string }): React.JSX.Element {
  return (
    <View style={styles.divider} accessibilityRole="text" accessibilityLabel={label}>
      <View style={styles.rule} />
      <Text style={styles.dividerLabel}>{label}</Text>
      <View style={styles.rule} />
    </View>
  )
}

/** A row the agent did not write in its own words, drawn as desktop's `NativeChatNoticeRow` and
 *  its faint system asides are, so it never reads as the agent speaking. */
export function MobileNativeChatNoticeRow({
  blocks,
  fontScale,
  onOpenFile,
  onLongPress
}: {
  blocks: readonly NativeChatBlock[]
  fontScale: number
  onOpenFile?: (relativePath: string) => void
  /** Android only: a long press on a plan's link opens the row's actions sheet. */
  onLongPress?: () => void
}): React.JSX.Element | null {
  useMobileColorScheme()
  const notice = nativeChatNoticeBlock(blocks)
  // A system row with no notice of its own is an aside, a size under the agent's prose.
  const aside = [styles.faint, scaledType(typography.bodySize, fontScale)]
  if (!notice) {
    const text = blocks
      .filter(isTextBlock)
      .map((block) => block.text)
      .join('\n')
    return text ? (
      <Text selectable={INLINE_TEXT_SELECTION} style={aside}>
        {text}
      </Text>
    ) : null
  }
  if (notice.presentation === AVATAR_HOST_NOTE_PRESENTATION) {
    return (
      <View>
        {blocks.filter(isTextBlock).map((line, index) => (
          <Text
            key={index}
            selectable={INLINE_TEXT_SELECTION}
            numberOfLines={1}
            style={[styles.faint, scaledType(typography.metaSize, fontScale)]}
          >
            {line.text}
          </Text>
        ))}
      </View>
    )
  }
  const review = readChatReviewNotice(notice)
  if (review) {
    return <MobileNativeChatReviewRow notice={review} fontScale={fontScale} />
  }
  if (notice.checklist) {
    return <MobileVerificationChecklistCard checklist={notice.checklist} fontScale={fontScale} />
  }
  if (notice.presentation === AVATAR_REFRESHED_PRESENTATION) {
    return <NoticeDivider label={AVATAR_REFRESHED_LABEL} />
  }
  const look = nativeChatNoticeLook(notice)
  switch (look.kind) {
    case 'divider': {
      const size =
        look.label === 'compaction' ? describeCompactionTokens(notice.compaction) : undefined
      const detail =
        size?.kind === 'change'
          ? `${size.before} → ${size.after} tokens`
          : size?.kind === 'before'
            ? `Before: ${size.count} tokens`
            : size?.kind === 'after'
              ? `After: ${size.count} tokens`
              : null
      const label = detail
        ? `${NATIVE_CHAT_NOTICE_COPY[look.label]} · ${detail}`
        : NATIVE_CHAT_NOTICE_COPY[look.label]
      return <NoticeDivider label={label} />
    }
    case 'command-output':
      return (
        <Text
          selectable={INLINE_TEXT_SELECTION}
          style={[styles.commandOutput, scaledType(MONO_SIZE, fontScale, 5)]}
        >
          {notice.text}
        </Text>
      )
    case 'host-status':
      return (
        <Text
          selectable={INLINE_TEXT_SELECTION}
          style={[styles.faint, scaledType(TEXT_SIZE, fontScale)]}
        >
          {AGENT_SESSION_HOST_STATUS_COPY[look.presentation]}
        </Text>
      )
    case 'plan':
      return (
        <View style={styles.card}>
          <Text style={styles.planTitle}>{NATIVE_CHAT_NOTICE_COPY.plan}</Text>
          <MobileMarkdown
            content={notice.text}
            rangeSelectable
            textScale={fontScale}
            onOpenFile={onOpenFile}
            onLongPress={onLongPress}
          />
        </View>
      )
    case 'aside':
      return (
        <Text selectable={INLINE_TEXT_SELECTION} style={aside}>
          {notice.text}
        </Text>
      )
    case 'line': {
      const lineText = usageLimitLineText(notice)
      const textStyle = [
        styles.line,
        scaledType(TEXT_SIZE, fontScale),
        look.tone && { color: toneColor(look.tone) }
      ]
      if (!look.tone) {
        return (
          <Text selectable={INLINE_TEXT_SELECTION} style={textStyle}>
            {lineText}
          </Text>
        )
      }
      const Icon =
        look.tone === 'warning' ? AlertTriangle : look.tone === 'error' ? AlertCircle : Info
      return (
        <View style={[styles.card, styles.toneCard]}>
          <Icon
            size={16 * fontScale}
            color={toneColor(look.tone)}
            strokeWidth={2}
            style={styles.toneIcon}
          />
          <Text selectable={INLINE_TEXT_SELECTION} style={[...textStyle, styles.toneText]}>
            {lineText}
          </Text>
        </View>
      )
    }
  }
}

const styles = themedStyleSheet(() => ({
  divider: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm
  },
  rule: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle
  },
  dividerLabel: {
    color: colors.textMuted,
    fontSize: typography.metaSize
  },
  faint: {
    color: colors.textMuted
  },
  commandOutput: {
    color: colors.textPrimary,
    fontFamily: typography.monoFamily
  },
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    borderRadius: radii.row,
    backgroundColor: colors.bgPanel,
    padding: spacing.md,
    gap: spacing.sm
  },
  planTitle: {
    color: colors.textPrimary,
    fontSize: typography.bodySize,
    fontWeight: '600'
  },
  toneCard: {
    flexDirection: 'row',
    alignItems: 'flex-start'
  },
  toneIcon: {
    marginTop: 2
  },
  line: {
    color: colors.textPrimary
  },
  toneText: {
    flex: 1
  }
}))
