import { Text, View } from 'react-native'
import { Check } from 'lucide-react-native'
import type { ViewAnswering } from '../../../../src/shared/view-spec/view-answering'
import { asString } from '../../../../src/shared/view-spec/view-prop-readers'
import { asFieldQuestion } from '../../../../src/shared/view-spec/view-reply-validation'
import type { ViewNode } from '../../../../src/shared/view-spec/view-spec-types'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { colors, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'
import { scaledType } from '../mobile-native-chat-message-styles'
import { WorkflowButton } from '../workflows/WorkflowFields'
import { decisionEvidence } from './mobile-decision-evidence'
import { answerSummaryWords } from './mobile-decision-words'
import { MobileDecisionEvidence } from './MobileDecisionEvidence'
import { MobileDecisionField, type FocusableControl } from './MobileDecisionField'

export type DecisionNodeContext = {
  answering: ViewAnswering
  fontScale: number
  /** Names what the reader opened, so it stays open while the row is off screen. */
  disclosureKey: string
  registerControl: (questionId: string) => (control: FocusableControl | null) => void
}

/** What the submit button below it will send, answer by answer. */
function OutgoingSummary({ context }: { context: DecisionNodeContext }): React.JSX.Element {
  const t = useMobileTranslation()
  const line = scaledType(typography.metaSize, context.fontScale)
  return (
    <View style={styles.outgoing}>
      <Text accessibilityRole="header" style={[styles.heading, line]}>
        {t('session.decision.outgoing', 'Your answer')}
      </Text>
      {context.answering.outgoing.map(({ id, question, field }) => (
        <Text key={id} style={[styles.muted, line]}>
          {`${question} `}
          <Text style={styles.answer}>
            {field ? answerSummaryWords(field, t) : t('session.decision.noAnswer', 'No answer')}
          </Text>
        </Text>
      ))}
    </View>
  )
}

/** One choice of a decision that is over: the chosen one is marked, and none is a control. */
function SettledChoice({
  label,
  chosen,
  fontScale
}: {
  label: string
  chosen: boolean
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  return (
    <View
      style={styles.settled}
      accessible
      accessibilityLabel={
        chosen ? t('session.decision.chosenChoice', '{{choice}}, chosen', { choice: label }) : label
      }
    >
      {chosen ? <Check size={16 * fontScale} color={colors.statusGreen} strokeWidth={2.5} /> : null}
      <Text
        style={[
          chosen ? styles.answer : styles.muted,
          styles.settledLabel,
          scaledType(typography.bodySize, fontScale)
        ]}
      >
        {label}
      </Text>
    </View>
  )
}

function DecisionButton({
  node,
  context
}: {
  node: ViewNode
  context: DecisionNodeContext
}): React.JSX.Element | null {
  const { answering, fontScale } = context
  const { phase, mode, controls, submittingActionId } = answering
  const label = asString(node.props?.label)
  const action = asString(node.props?.action)
  if (phase.kind === 'answered') {
    // a form's answers stay in its fields, so its submit button has nothing left to say
    return mode === 'form' ? null : (
      <SettledChoice label={label} chosen={phase.reply.actionId === action} fontScale={fontScale} />
    )
  }
  return (
    <>
      {mode === 'form' && phase.kind !== 'inactive' ? <OutgoingSummary context={context} /> : null}
      <WorkflowButton
        label={label}
        {...(node.props?.variant === 'primary' ? { variant: 'primary' as const } : {})}
        disabled={controls !== 'live'}
        busy={phase.kind === 'sending' && submittingActionId === action}
        fontScale={fontScale}
        onPress={() => answering.press(action)}
      />
    </>
  )
}

/** One node of a decision's checked spec, top to bottom: a phone has no room for columns. */
export function MobileDecisionNode({
  node,
  path,
  context
}: {
  node: ViewNode
  path: string
  context: DecisionNodeContext
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  if (node.type === 'button') {
    return <DecisionButton node={node} context={context} />
  }
  if (node.type === 'field') {
    const question = asFieldQuestion(node.props?.question)
    return question ? (
      <MobileDecisionField
        question={question}
        answering={context.answering}
        fontScale={context.fontScale}
        controlRef={context.registerControl(question.id)}
      />
    ) : null
  }
  const evidence = decisionEvidence(node, t)
  if (evidence) {
    return (
      <MobileDecisionEvidence
        evidence={evidence}
        disclosureKey={`${context.disclosureKey}:${path}`}
        fontScale={context.fontScale}
      />
    )
  }
  return (
    <View style={styles.group}>
      {node.type === 'section' ? (
        <Text
          accessibilityRole="header"
          style={[styles.heading, scaledType(typography.bodySize, context.fontScale)]}
        >
          {asString(node.props?.title)}
        </Text>
      ) : null}
      {(node.children ?? []).map((child, index) => (
        <MobileDecisionNode key={index} node={child} path={`${path}.${index}`} context={context} />
      ))}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  group: { gap: spacing.md },
  heading: { color: colors.textPrimary, fontWeight: '600' },
  outgoing: { gap: spacing.xs },
  muted: { color: colors.textSecondary },
  answer: { color: colors.textPrimary, fontWeight: '600' },
  settled: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  settledLabel: { flexShrink: 1 }
}))
