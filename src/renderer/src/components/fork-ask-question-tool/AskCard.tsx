import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import { AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE } from '../../../../shared/avatar/avatar-agent-contract'
import type { AskAnswers } from '../../../../shared/fork-ask-question-tool/ask-answer-envelope'
import { isTerminalAskStatus } from '../../../../shared/fork-ask-question-tool/ask-answer-envelope'
import type {
  AskPartial,
  AskQuestion
} from '../../../../shared/fork-ask-question-tool/ask-question-schema'
import type { AskCardModel } from './ask-card-model'
import { initialDraftFor, draftsToPartial, type AskQuestionDraft } from './ask-question-draft'
import { buildAskSubmission, type AskSubmissionResult } from './build-ask-submission'
import { AskQuestionFrame } from './AskQuestionFrame'
import { AskFieldControl } from './AskFieldControl'
import { AskCollapsedSummary } from './AskCollapsedSummary'

export type AskCardProps = {
  model: AskCardModel
  onSubmit: (answers: AskAnswers, skipped: string[]) => void
  onCancel: () => void
  /** Whether the submitted answer is still being delivered to the agent. */
  isSubmitting?: boolean
  /** Why the last submit did not land; shown above the actions. */
  submitError?: string | null
  /** Fires with the normalized partial on every draft change; callers own debouncing the send. */
  onDraftChange?: (partial: AskPartial) => void
}

/**
 * The question text without the notice a verified avatar hold appends as its last line for old
 * clients. This build can approve those holds, so the line is noise here.
 */
function withoutOldClientLine(question: AskQuestion): AskQuestion {
  const text = question.question
  if (
    text !== AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE &&
    !text.endsWith(`\n${AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE}`)
  ) {
    return question
  }
  return {
    ...question,
    question: text
      .slice(0, text.length - AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE.length)
      .replace(/\n+$/, '')
  }
}

function questionCountLabel(count: number): string {
  return count === 1
    ? translate('components.fork-ask-question-tool.askCard.header_one', '{{count}} question', {
        count
      })
    : translate('components.fork-ask-question-tool.askCard.header_other', '{{count}} questions', {
        count
      })
}

function buildInitialDrafts(model: AskCardModel): Record<string, AskQuestionDraft> {
  return Object.fromEntries(
    model.spec.questions.map((question) => [
      question.id,
      initialDraftFor(model.partial[question.id])
    ])
  )
}

/**
 * Renders an agent's ask as an editable form (props in, answers out) or, once
 * resolved, a read-only summary. Callers own docking and identify each ask by
 * mounting with `key={model.askId}` — this component keeps its own draft
 * state for the lifetime of the mount and does not reset it on prop changes.
 */
export function AskCard({
  model,
  onSubmit,
  onCancel,
  isSubmitting = false,
  submitError = null,
  onDraftChange
}: AskCardProps): React.JSX.Element {
  const [drafts, setDrafts] = useState<Record<string, AskQuestionDraft>>(() =>
    buildInitialDrafts(model)
  )
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [review, setReview] = useState<Extract<AskSubmissionResult, { ok: true }> | null>(null)
  const submitRef = useRef<HTMLButtonElement>(null)

  if (isTerminalAskStatus(model.status) && model.result) {
    return <AskCollapsedSummary status={model.status} result={model.result} />
  }

  const updateDraft = (questionId: string, next: AskQuestionDraft): void => {
    const updated = { ...drafts, [questionId]: next }
    setDrafts(updated)
    onDraftChange?.(draftsToPartial(updated))
    setErrors((prev) => {
      if (!(questionId in prev)) {
        return prev
      }
      const next = { ...prev }
      delete next[questionId]
      return next
    })
  }

  const handleSubmit = (): void => {
    const submission = buildAskSubmission(model.spec.questions, drafts)
    if (!submission.ok) {
      setErrors(submission.errors)
      return
    }
    if (model.spec.questions.length > 1 && submission.skipped.length > 0) {
      setReview(submission)
      return
    }
    onSubmit(submission.answers, submission.skipped)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <div className="shrink-0 border-b border-border px-4 py-2 text-xs font-medium text-muted-foreground">
        {questionCountLabel(model.spec.questions.length)}
      </div>
      <div className="scrollbar-sleek min-h-0 flex-1 divide-y divide-border/60 overflow-y-auto">
        {model.spec.questions.map((original) => {
          const question = withoutOldClientLine(original)
          return (
            <AskQuestionFrame key={question.id} question={question} error={errors[question.id]}>
              <AskFieldControl
                question={question}
                draft={drafts[question.id]!}
                onChange={(next) => updateDraft(question.id, next)}
                disabled={isSubmitting}
                invalid={Boolean(errors[question.id])}
              />
            </AskQuestionFrame>
          )
        })}
      </div>
      {submitError ? (
        <p
          role="alert"
          className="shrink-0 border-t border-border px-4 py-2 text-xs text-destructive"
        >
          {submitError}
        </p>
      ) : null}
      <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border p-3">
        <Button type="button" variant="ghost" onClick={onCancel} disabled={isSubmitting}>
          {translate('components.fork-ask-question-tool.askCard.cancel', 'Cancel')}
        </Button>
        <Button ref={submitRef} type="button" onClick={handleSubmit} disabled={isSubmitting}>
          {isSubmitting
            ? translate('components.fork-ask-question-tool.askCard.submitting', 'Submitting…')
            : translate('components.fork-ask-question-tool.askCard.submit', 'Submit')}
        </Button>
      </div>
      {review ? (
        <Dialog open onOpenChange={(open) => !open && setReview(null)}>
          <DialogContent
            size="compact"
            scrollable
            showCloseButton={false}
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              submitRef.current?.focus()
            }}
          >
            <DialogHeader>
              <DialogTitle size="compact">
                {translate(
                  'components.fork-ask-question-tool.askCard.reviewSkips',
                  'Submit with unanswered questions?'
                )}
              </DialogTitle>
              <DialogDescription size="compact">
                {translate(
                  'components.fork-ask-question-tool.askCard.skipList',
                  'These questions will be skipped:'
                )}
              </DialogDescription>
            </DialogHeader>
            <ul className="list-disc space-y-1 pl-5 text-sm [overflow-wrap:anywhere]">
              {model.spec.questions
                .filter((question) => review.skipped.includes(question.id))
                .map((question) => (
                  <li key={question.id}>{withoutOldClientLine(question).question}</li>
                ))}
            </ul>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  {translate(
                    'components.fork-ask-question-tool.askCard.keepEditing',
                    'Keep editing'
                  )}
                </Button>
              </DialogClose>
              <Button
                type="button"
                onClick={() => {
                  setReview(null)
                  onSubmit(review.answers, review.skipped)
                }}
              >
                {translate(
                  'components.fork-ask-question-tool.askCard.submitAndSkip',
                  'Submit and skip'
                )}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  )
}
