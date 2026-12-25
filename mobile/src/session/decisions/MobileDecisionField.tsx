import type { ReactNode } from 'react'
import {
  AccessibilityInfo,
  Platform,
  Pressable,
  Text,
  View,
  type View as NativeView
} from 'react-native'
import type { ViewAnswering } from '../../../../src/shared/view-spec/view-answering'
import type { ViewReplyValue } from '../../../../src/shared/view-spec/view-interaction-types'
import type { ViewFieldQuestion } from '../../../../src/shared/view-spec/view-spec-types'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { colors, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { scaledType } from '../mobile-native-chat-message-styles'
import { WorkflowChoiceRow, WorkflowTextField } from '../workflows/WorkflowFields'
import { answerWords, confirmWords, fieldProblemWords } from './mobile-decision-words'

/** What a card moves focus to when an answer stops the submit. */
export type FocusableControl = { focus: () => void }

/** A native choice row takes no keyboard focus, so there the screen reader is moved to it. */
function focusableRow(row: NativeView | null): FocusableControl | null {
  return (
    row && {
      focus: () =>
        Platform.OS === 'web' ? row.focus() : AccessibilityInfo.sendAccessibilityEvent(row, 'focus')
    }
  )
}

type FieldProps = {
  question: ViewFieldQuestion
  answering: ViewAnswering
  fontScale: number
  /** Takes the field's first control while it is drawn. */
  controlRef: (control: FocusableControl | null) => void
}

type ChoiceOption = { value: string | boolean; label: string; description?: string }

function OneOf({
  question,
  options,
  answering,
  fontScale,
  controlRef
}: FieldProps & { options: readonly ChoiceOption[] }): React.JSX.Element {
  const t = useMobileTranslation()
  const { entries, controls, change } = answering
  const chosen = entries[question.id]
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={question.question}>
      {options.map((option, index) => (
        <WorkflowChoiceRow
          key={String(option.value)}
          {...(index === 0 ? { ref: (row) => controlRef(focusableRow(row)) } : {})}
          label={option.label}
          {...(option.description ? { description: option.description } : {})}
          selected={chosen === option.value}
          disabled={controls !== 'live'}
          fontScale={fontScale}
          onPress={() => change(question.id, option.value)}
        />
      ))}
      {question.required !== true && chosen !== undefined && controls === 'live' ? (
        <Pressable
          style={({ pressed }) => [styles.clear, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel={t('session.decision.clearAnswer', 'Clear {{question}}', {
            question: question.question
          })}
          onPress={() => change(question.id, undefined)}
        >
          <Text style={[styles.clearText, scaledType(typography.bodySize, fontScale)]}>
            {t('session.decision.clear', 'Clear')}
          </Text>
        </Pressable>
      ) : null}
    </View>
  )
}

function AnyOf({ question, answering, fontScale, controlRef }: FieldProps): React.JSX.Element {
  const { entries, controls, change } = answering
  const entry = entries[question.id]
  const chosen = Array.isArray(entry) ? entry : []
  const options = question.options ?? []
  return (
    <View accessibilityLabel={question.question}>
      {options.map((option, index) => (
        <WorkflowChoiceRow
          key={option.value}
          {...(index === 0 ? { ref: (row) => controlRef(focusableRow(row)) } : {})}
          multi
          label={option.label}
          {...(option.description ? { description: option.description } : {})}
          selected={chosen.includes(option.value)}
          disabled={controls !== 'live'}
          fontScale={fontScale}
          onPress={() =>
            change(
              question.id,
              options.flatMap(({ value }) =>
                chosen.includes(value) !== (value === option.value) ? [value] : []
              )
            )
          }
        />
      ))}
    </View>
  )
}

const entryText = (entry: ViewReplyValue | undefined): string =>
  entry === undefined ? '' : String(entry)

function Typed({
  question,
  answering,
  fontScale,
  controlRef,
  problem
}: FieldProps & { problem: string | undefined }): React.JSX.Element {
  const { entries, controls, change, engage, disengage } = answering
  const free = question.type === 'text' && question.format === undefined && !question.pattern
  return (
    <WorkflowTextField
      ref={controlRef}
      value={entryText(entries[question.id])}
      onChangeText={(text) => change(question.id, text)}
      placeholder=""
      accessibilityLabel={question.question}
      {...(problem ? { accessibilityHint: problem } : {})}
      disabled={controls !== 'live'}
      multiline={question.type === 'text' && question.multiline === true}
      fontScale={fontScale}
      {...(question.type === 'number'
        ? // iOS leaves the minus sign off its decimal pad
          { inputMode: question.min !== undefined && question.min >= 0 ? 'decimal' : 'text' }
        : question.format
          ? { inputMode: question.format }
          : {})}
      autoCapitalize={free ? 'sentences' : 'none'}
      autoCorrect={free}
      onFocus={engage}
      onBlur={disengage}
    />
  )
}

function Question({
  question,
  fontScale,
  children
}: {
  question: ViewFieldQuestion
  fontScale: number
  children: ReactNode
}): React.JSX.Element {
  const t = useMobileTranslation()
  return (
    <View style={styles.field}>
      {question.header ? (
        <Text style={[styles.muted, scaledType(typography.metaSize, fontScale)]}>
          {question.header}
        </Text>
      ) : null}
      <Text style={[styles.question, scaledType(typography.bodySize, fontScale)]}>
        {question.question}
        {question.required === true ? null : (
          <Text style={styles.muted}>{` ${t('session.decision.optional', '(optional)')}`}</Text>
        )}
      </Text>
      {children}
    </View>
  )
}

/** One question of a form: its control and what is wrong with the entry, or its settled answer. */
export function MobileDecisionField(props: FieldProps): React.JSX.Element {
  useMobileColorScheme()
  const { question, answering, fontScale } = props
  const t = useMobileTranslation()
  const { phase, problemIds } = answering
  if (phase.kind === 'answered') {
    const field = phase.reply.fields.find((answered) => answered.id === question.id)
    const words = field ? answerWords(field, t) : t('session.decision.noAnswer', 'No answer')
    return (
      <View accessible accessibilityLabel={`${question.question}, ${words}`}>
        <Text style={[styles.muted, scaledType(typography.bodySize, fontScale)]}>
          {question.question}
        </Text>
        <Text style={[styles.question, scaledType(typography.bodySize, fontScale)]}>{words}</Text>
      </View>
    )
  }
  const problem = problemIds.has(question.id) ? fieldProblemWords(question, t) : undefined
  let control: React.JSX.Element
  switch (question.type) {
    case 'select':
      control = <OneOf {...props} options={question.options ?? []} />
      break
    case 'confirm':
      control = (
        <OneOf
          {...props}
          options={[true, false].map((value) => ({ value, label: confirmWords(value, t) }))}
        />
      )
      break
    case 'multiselect':
      control = <AnyOf {...props} />
      break
    default:
      control = <Typed {...props} problem={problem} />
  }
  return (
    <Question question={question} fontScale={fontScale}>
      {control}
      {problem ? (
        <Text style={[styles.problem, scaledType(typography.metaSize, fontScale)]}>{problem}</Text>
      ) : null}
    </Question>
  )
}

const styles = themedStyleSheet(() => ({
  field: { gap: spacing.xs },
  question: { color: colors.textPrimary, fontWeight: '600' },
  muted: { color: colors.textSecondary, fontWeight: '400' },
  problem: { color: colors.statusRed },
  clear: { minHeight: 44, minWidth: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  clearText: { color: colors.textSecondary, fontWeight: '600' },
  pressed: { opacity: 0.6 }
}))
