import { useState } from 'react'
import { z } from 'zod'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { translate } from '@/i18n/i18n'
import { AskOptionQuestion } from '../../fork-ask-question-tool/AskOptionQuestion'
import { AskTextQuestion } from '../../fork-ask-question-tool/AskTextQuestion'
import type { AskQuestionDraft } from '../../fork-ask-question-tool/ask-question-draft'
import type {
  AskMultiselectQuestion,
  AskSelectQuestion,
  AskTextQuestion as AskTextQuestionSpec
} from '../../../../../shared/fork-ask-question-tool/ask-question-schema'
import type { BrainstormAnswer } from '../../../../../shared/agent-session-brainstorm/brainstorm-events'
import { stepBlockId } from '../../../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import type {
  BrainstormQuestion,
  BrainstormStepOf
} from '../../../../../shared/agent-session-brainstorm/brainstorm-steps'
import { HtmlFrame } from '../panels/view-render/HtmlFrame'
import { BrainstormCardFrame } from './BrainstormCardFrame'
import { BrainstormDiagram } from './BrainstormMarkdown'
import { BrainstormThread } from './BrainstormThread'
import { useRequiredBrainstormEnv } from './brainstorm-env'
import { useBrainstormDraft } from './use-brainstorm-draft'

type QuestionsStep = BrainstormStepOf<'questions'>
type QuestionsAnswer = Extract<BrainstormAnswer, { kind: 'questions' }>
type QuestionDraft = { selected?: string[]; other?: string; text?: string }
type QuestionsDraft = { answers: Record<string, QuestionDraft> }

const QuestionsDraftSchema = z.object({
  answers: z
    .record(
      z.string(),
      z.object({
        selected: z.array(z.string()).optional(),
        other: z.string().optional(),
        text: z.string().optional()
      })
    )
    .default({})
})

function parseDraft(raw: unknown): QuestionsDraft | null {
  const parsed = QuestionsDraftSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

function toAskDraft(draft: QuestionDraft | undefined): AskQuestionDraft {
  return {
    selected: draft?.selected ?? [],
    freeText: draft?.other ?? '',
    text: draft?.text ?? '',
    confirm: null
  }
}

function fromAskDraft(draft: AskQuestionDraft): QuestionDraft {
  return {
    ...(draft.selected.length > 0 ? { selected: draft.selected } : {}),
    ...(draft.freeText === '' ? {} : { other: draft.freeText }),
    ...(draft.text === '' ? {} : { text: draft.text })
  }
}

function toAskQuestion(
  question: BrainstormQuestion
): AskSelectQuestion | AskMultiselectQuestion | AskTextQuestionSpec {
  const common = {
    id: question.id,
    question: question.prompt,
    required: false,
    ...(question.header === undefined ? {} : { header: question.header })
  }
  if (question.type === 'text') {
    return { ...common, type: 'text', multiline: true }
  }
  return {
    ...common,
    type: question.type === 'multi' ? 'multiselect' : 'select',
    options: question.options.map((option) => ({
      value: option.id,
      label: option.label,
      ...(option.description === undefined ? {} : { description: option.description })
    }))
  }
}

/** What goes to the agent: an unanswered question is logged as skipped, never defaulted. */
export function buildQuestionsAnswer(step: QuestionsStep, draft: QuestionsDraft): QuestionsAnswer {
  const answers: QuestionsAnswer['answers'] = {}
  for (const question of step.questions) {
    const given = draft.answers[question.id]
    const optionIds = question.type === 'text' ? [] : question.options.map((option) => option.id)
    const selected = (given?.selected ?? []).filter((id) => optionIds.includes(id))
    const other = given?.other?.trim() ?? ''
    const text = given?.text?.trim() ?? ''
    answers[question.id] =
      selected.length === 0 && other === '' && text === ''
        ? { skipped: true }
        : {
            ...(selected.length > 0 ? { selected } : {}),
            ...(other === '' ? {} : { other }),
            ...(text === '' ? {} : { text })
          }
  }
  return { kind: 'questions', answers }
}

function QuestionPreviews({
  question
}: {
  question: BrainstormQuestion
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  if (question.type === 'text') {
    return null
  }
  const previews = question.options.flatMap((option) =>
    option.preview_html === undefined
      ? []
      : [{ id: option.id, label: option.label, html: option.preview_html }]
  )
  if (previews.length === 0) {
    return null
  }
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="text-xs text-muted-foreground underline-offset-2 hover:underline"
        >
          {open
            ? translate('components.chat.brainstorm.hidePreviews', 'Hide previews')
            : translate('components.chat.brainstorm.showPreviews', 'Show previews')}
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-2 grid gap-2 sm:grid-cols-2" data-brainstorm-previews="">
          {previews.map((preview) => (
            <figure key={preview.id} className="m-0 flex min-w-0 flex-col gap-1">
              <HtmlFrame
                html={preview.html}
                interactive={false}
                height={140}
                title={translate(
                  'components.chat.brainstorm.previewTitle',
                  'Preview of {{option}}',
                  {
                    option: preview.label
                  }
                )}
              />
              <figcaption className="text-xs text-muted-foreground">{preview.label}</figcaption>
            </figure>
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

function QuestionBlock({
  stepId,
  question,
  draft,
  disabled,
  onChange
}: {
  stepId: string
  question: BrainstormQuestion
  draft: AskQuestionDraft
  disabled: boolean
  onChange: (next: AskQuestionDraft) => void
}): React.JSX.Element {
  const ask = toAskQuestion(question)
  const recommended =
    question.type === 'text'
      ? undefined
      : question.options.find((option) => option.id === question.recommended)
  return (
    <div
      data-brainstorm-question={question.id}
      className="flex flex-col gap-2 border-t border-dashed border-border pt-3 first:border-t-0 first:pt-0"
    >
      <div className="flex flex-col gap-0.5">
        {question.header ? (
          <p className="text-2xs uppercase tracking-wide text-muted-foreground">
            {question.header}
          </p>
        ) : null}
        <p className="text-sm font-medium text-foreground">{question.prompt}</p>
      </div>
      {question.content_html ? (
        <HtmlFrame
          html={question.content_html}
          interactive={false}
          height={160}
          title={translate('components.chat.brainstorm.contentTitle', 'Context for {{prompt}}', {
            prompt: question.prompt
          })}
        />
      ) : null}
      {question.diagram ? <BrainstormDiagram source={question.diagram} /> : null}
      {recommended ? (
        <p className="text-xs text-muted-foreground">
          <Badge variant="outline">
            {translate('components.chat.brainstorm.recommendedOption', 'Recommended: {{option}}', {
              option: recommended.label
            })}
          </Badge>
        </p>
      ) : null}
      {ask.type === 'text' ? (
        <AskTextQuestion
          question={ask}
          draft={draft}
          disabled={disabled}
          invalid={false}
          onChange={onChange}
        />
      ) : (
        <AskOptionQuestion question={ask} draft={draft} disabled={disabled} onChange={onChange} />
      )}
      <QuestionPreviews question={question} />
      <BrainstormThread blockId={stepBlockId(stepId, `q-${question.id}`)} />
    </div>
  )
}

/** An open batch of questions: the ask rows for each, a thread per question, and one Submit. */
export function BrainstormQuestionsCard({
  stepId,
  step
}: {
  stepId: string
  step: QuestionsStep
}): React.JSX.Element {
  const { actions } = useRequiredBrainstormEnv()
  const draft = useBrainstormDraft<QuestionsDraft>(stepId, 'questions', { answers: {} }, parseDraft)
  const [submitting, setSubmitting] = useState(false)
  const submit = (): void => {
    setSubmitting(true)
    draft.discard()
    void actions
      .submit(stepId, buildQuestionsAnswer(step, draft.value))
      .finally(() => setSubmitting(false))
  }
  return (
    <BrainstormCardFrame
      stepId={stepId}
      title={step.title}
      meta={
        step.questions.length === 1
          ? translate('components.chat.brainstorm.questionCount_one', '{{count}} question', {
              count: 1
            })
          : translate('components.chat.brainstorm.questionCount_other', '{{count}} questions', {
              count: step.questions.length
            })
      }
      {...(step.intro_md === undefined ? {} : { introMd: step.intro_md })}
      footer={
        <>
          <span className="text-xs text-muted-foreground">
            {translate(
              'components.chat.brainstorm.skipHint',
              "Skipping a question is fine; it's logged as open."
            )}
          </span>
          <Button type="button" size="sm" disabled={submitting} onClick={submit}>
            {submitting
              ? translate('components.chat.brainstorm.submitting', 'Submitting…')
              : translate('components.chat.brainstorm.submit', 'Submit')}
          </Button>
        </>
      }
    >
      {step.questions.map((question) => (
        <QuestionBlock
          key={question.id}
          stepId={stepId}
          question={question}
          draft={toAskDraft(draft.value.answers[question.id])}
          disabled={submitting}
          onChange={(next) =>
            draft.update({
              answers: { ...draft.value.answers, [question.id]: fromAskDraft(next) }
            })
          }
        />
      ))}
    </BrainstormCardFrame>
  )
}
