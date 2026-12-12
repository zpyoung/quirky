import { Platform, Text, View } from 'react-native'
import {
  Check,
  ShieldCheck,
  ShieldOff,
  ShieldQuestion,
  ShieldX,
  type LucideIcon
} from 'lucide-react-native'
import type {
  AgentJournalApprovalItem,
  AgentJournalQuestionItem,
  AgentJournalResolution
} from '../../../src/shared/agent-session-journal-types'
import {
  NATIVE_CHAT_RECEIPT_COPY,
  nativeChatApprovalSubject,
  nativeChatReceiptChoices,
  type NativeChatResolvedPrompt
} from '../../../src/shared/native-chat-resolution-receipt'
import { nativeChatApprovalDecision } from '../../../src/shared/native-chat-work-run-steps'
import { INLINE_TEXT_SELECTION } from '../components/inline-text-selection'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { scaledType } from './mobile-native-chat-message-styles'
import { MobileNativeChatMessageTime } from './MobileNativeChatMessageTime'

function outcomeWords(resolution: AgentJournalResolution): string | null {
  const cancelled = resolution.state === 'cancelled'
  if (resolution.resolvedBy === null) {
    return cancelled ? NATIVE_CHAT_RECEIPT_COPY.cancelled : null
  }
  return (
    cancelled ? NATIVE_CHAT_RECEIPT_COPY.cancelledBy : NATIVE_CHAT_RECEIPT_COPY.resolver
  ).replace('{{device}}', resolution.resolvedBy)
}

/** An answered or cancelled approval as a step of the run that asked: which way it went, then
 *  what it was for. A cancellation says so and never reads as a denial. */
function ApprovalReceipt({
  body,
  fontScale
}: {
  body: AgentJournalApprovalItem
  fontScale: number
}): React.JSX.Element {
  const decision = nativeChatApprovalDecision(body)
  const chosen = body.options.find((option) => option.id === body.resolution.selectedOptionId)
  const [Icon, color, word]: [LucideIcon, string, string] =
    decision === 'allowed'
      ? [ShieldCheck, colors.statusGreen, 'Allowed']
      : decision === 'denied'
        ? [ShieldX, colors.statusRed, 'Denied']
        : decision === 'cancelled'
          ? [ShieldOff, colors.textMuted, NATIVE_CHAT_RECEIPT_COPY.cancelled]
          : [ShieldQuestion, colors.textMuted, chosen?.label ?? NATIVE_CHAT_RECEIPT_COPY.resolved]
  const text = [styles.meta, scaledType(typography.metaSize, fontScale, 5)]
  const outcome = outcomeWords(body.resolution)
  const subject = nativeChatApprovalSubject(body)
  return (
    <View
      testID="native-chat-approval-receipt"
      accessibilityLabel={[word, subject, outcome].filter(Boolean).join(' · ')}
      style={styles.step}
    >
      <Icon size={14 * fontScale} color={color} strokeWidth={2} />
      <Text style={[text, styles.word]}>{word}</Text>
      <Text style={text}>·</Text>
      <Text selectable={INLINE_TEXT_SELECTION} style={[text, styles.subject]} numberOfLines={1}>
        {subject}
      </Text>
    </View>
  )
}

/** An answered or cancelled question as the agent's bubble: each question with its options
 *  numbered, every pick checked and tinted, and any typed answer below them. */
function QuestionReceipt({
  body,
  fontScale
}: {
  body: AgentJournalQuestionItem
  fontScale: number
}): React.JSX.Element {
  const text = scaledType(typography.bodySize, fontScale)
  const meta = [styles.meta, scaledType(typography.metaSize, fontScale, 5)]
  const outcome = outcomeWords(body.resolution)
  return (
    <View testID="native-chat-question-receipt" style={styles.bubble}>
      {nativeChatReceiptChoices(body).map((choice) => (
        <View key={choice.id} style={styles.choice}>
          <Text selectable={INLINE_TEXT_SELECTION} style={[styles.question, text]}>
            {choice.question}
          </Text>
          {choice.options.map((option) => (
            <View
              key={option.number}
              testID={option.selected ? 'native-chat-receipt-picked' : 'native-chat-receipt-option'}
              accessibilityState={{ selected: option.selected }}
              style={[styles.option, option.selected && styles.optionPicked]}
            >
              <Text style={[meta, styles.number]}>{`${option.number}.`}</Text>
              <Text style={[styles.optionLabel, text]}>{option.label}</Text>
              {option.selected ? (
                <Check size={14 * fontScale} color={colors.accent} strokeWidth={2} />
              ) : null}
            </View>
          ))}
          {choice.other !== null ? (
            <Text selectable={INLINE_TEXT_SELECTION} style={[styles.other, text]}>
              {choice.other === '' ? NATIVE_CHAT_RECEIPT_COPY.emptyAnswer : choice.other}
            </Text>
          ) : null}
          {choice.unreadable ? (
            <Text style={meta}>{NATIVE_CHAT_RECEIPT_COPY.unavailable}</Text>
          ) : null}
        </View>
      ))}
      {outcome ? (
        <View style={styles.outcome}>
          <Text style={meta}>{outcome}</Text>
          <MobileNativeChatMessageTime
            timestamp={body.resolution.resolvedAt}
            fontScale={fontScale}
          />
        </View>
      ) : null}
    </View>
  )
}

/** Desktop parity: `AskRow`. A prompt's receipt where it was asked; an open prompt draws nothing
 *  here, because it waits above the composer until the host accepts an answer. */
export function MobileNativeChatResolutionReceipt({
  body,
  fontScale
}: {
  body: NativeChatResolvedPrompt
  /** Unused: an open prompt draws nothing whoever can answer it. */
  awaiting?: boolean
  fontScale: number
}): React.JSX.Element | null {
  useMobileColorScheme()
  if (body.resolution.state === 'pending') {
    return null
  }
  return body.kind === 'approval' ? (
    <ApprovalReceipt body={body} fontScale={fontScale} />
  ) : (
    <QuestionReceipt body={body} fontScale={fontScale} />
  )
}

const styles = themedStyleSheet(() => ({
  step: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minWidth: 0
  },
  meta: {
    color: colors.textMuted
  },
  word: {
    color: colors.textPrimary
  },
  subject: {
    flexShrink: 1,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : typography.monoFamily
  },
  bubble: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    gap: spacing.sm,
    backgroundColor: colors.chatAgentSurface,
    borderRadius: radii.card,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm
  },
  choice: {
    gap: spacing.xs
  },
  question: {
    color: colors.textPrimary
  },
  option: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    borderRadius: radii.row,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs
  },
  optionPicked: {
    backgroundColor: colors.chatUserSurface
  },
  number: {
    minWidth: 16,
    textAlign: 'right'
  },
  optionLabel: {
    flex: 1,
    minWidth: 0,
    color: colors.textPrimary
  },
  other: {
    color: colors.textPrimary,
    paddingLeft: spacing.sm
  },
  outcome: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm
  }
}))
