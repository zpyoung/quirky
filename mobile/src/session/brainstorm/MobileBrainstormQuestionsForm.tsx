import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { BrainstormAnswer } from '../../../../src/shared/agent-session-brainstorm/brainstorm-events'
import type {
  BrainstormQuestion,
  BrainstormStepOf
} from '../../../../src/shared/agent-session-brainstorm/brainstorm-steps'
import {
  buildQuestionsAnswer,
  questionDraftOf,
  toggledSelection,
  type MobileBrainstormDraft,
  type MobileBrainstormQuestionDraft
} from './mobile-brainstorm-answers'
import {
  BrainstormActionRow,
  BrainstormButton,
  BrainstormChoiceRow,
  BrainstormMarkdown,
  BrainstormPreview,
  BrainstormTextField,
  brainstormStyles
} from './MobileBrainstormControls'

type Props = {
  step: BrainstormStepOf<'questions'>
  draft: MobileBrainstormDraft
  disabled: boolean
  error: string | null
  onDraft: (patch: MobileBrainstormDraft) => void
  onSubmit: (answer: BrainstormAnswer) => void
}

/** Single, multi and text questions, each with an Other answer, and one optional note. */
export function MobileBrainstormQuestionsForm({
  step,
  draft,
  disabled,
  error,
  onDraft,
  onSubmit
}: Props): React.JSX.Element {
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  const change = (question: BrainstormQuestion, patch: Partial<MobileBrainstormQuestionDraft>) => {
    setFieldErrors(({ [question.id]: _cleared, ...rest }) => rest)
    onDraft({
      questions: {
        ...draft.questions,
        [question.id]: { ...questionDraftOf(draft, question.id), ...patch }
      }
    })
  }

  const submit = () => {
    const built = buildQuestionsAnswer(step, draft)
    if (!built.ok) {
      setFieldErrors(built.errors)
      return
    }
    setFieldErrors({})
    onSubmit(built.answer)
  }

  return (
    <View>
      {step.questions.map((question) => {
        const each = questionDraftOf(draft, question.id)
        const selectedOption = question.type === 'text' ? undefined : each.selected[0]
        return (
          <View key={question.id} style={brainstormStyles.section}>
            {question.header ? (
              <Text style={brainstormStyles.eyebrow}>{question.header}</Text>
            ) : null}
            <Text style={brainstormStyles.heading}>{question.prompt}</Text>
            {question.content_html ? (
              <BrainstormPreview html={question.content_html} title={question.prompt} />
            ) : null}
            {question.diagram ? (
              <BrainstormMarkdown text={`\`\`\`mermaid\n${question.diagram}\n\`\`\``} />
            ) : null}
            {each.skipped ? (
              <Text style={brainstormStyles.muted}>Skipped</Text>
            ) : question.type === 'text' ? (
              <BrainstormTextField
                value={each.text}
                onChangeText={(text) => change(question, { text })}
                placeholder="Type your answer"
                disabled={disabled}
              />
            ) : (
              <View>
                {question.options.map((option) => {
                  const selected = each.selected.includes(option.id)
                  return (
                    <BrainstormChoiceRow
                      key={option.id}
                      label={option.label}
                      description={option.description}
                      badge={question.recommended === option.id ? 'Recommended' : undefined}
                      selected={selected}
                      multi={question.type === 'multi'}
                      disabled={disabled}
                      onPress={() =>
                        change(question, {
                          selected: toggledSelection(question, each.selected, option.id)
                        })
                      }
                    >
                      {question.type === 'single' &&
                      selectedOption === option.id &&
                      option.preview_html ? (
                        <BrainstormPreview html={option.preview_html} title={option.label} />
                      ) : null}
                    </BrainstormChoiceRow>
                  )
                })}
                <BrainstormTextField
                  value={each.other}
                  onChangeText={(other) => change(question, { other })}
                  placeholder="Other"
                  disabled={disabled}
                />
              </View>
            )}
            {fieldErrors[question.id] ? (
              <Text style={brainstormStyles.fieldError}>{fieldErrors[question.id]}</Text>
            ) : null}
            <Pressable
              onPress={() => change(question, { skipped: !each.skipped })}
              disabled={disabled}
              accessibilityRole="button"
              accessibilityLabel={each.skipped ? 'Answer this question' : 'Skip this question'}
              hitSlop={8}
            >
              <Text style={brainstormStyles.muted}>
                {each.skipped ? 'Answer instead' : 'Skip this question'}
              </Text>
            </Pressable>
          </View>
        )
      })}
      <BrainstormTextField
        value={draft.comment ?? ''}
        onChangeText={(comment) => onDraft({ comment })}
        placeholder="Add a note (optional)"
        disabled={disabled}
      />
      <BrainstormActionRow error={error}>
        <BrainstormButton label="Submit" onPress={submit} disabled={disabled} primary />
      </BrainstormActionRow>
    </View>
  )
}
