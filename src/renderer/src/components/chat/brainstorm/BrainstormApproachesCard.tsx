import { useState } from 'react'
import { z } from 'zod'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import type {
  BrainstormApproach,
  BrainstormStepOf
} from '../../../../../shared/agent-session-brainstorm/brainstorm-steps'
import { BrainstormCardFrame } from './BrainstormCardFrame'
import { BrainstormMarkdown } from './BrainstormMarkdown'
import { useRequiredBrainstormEnv } from './brainstorm-env'
import { useBrainstormDraft } from './use-brainstorm-draft'

type ApproachesDraft = { pick?: string; comment?: string }

const ApproachesDraftSchema = z.object({
  pick: z.string().optional(),
  comment: z.string().optional()
})

function parseDraft(raw: unknown): ApproachesDraft | null {
  const parsed = ApproachesDraftSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

function ApproachChoice({
  approach,
  selected,
  disabled,
  onPick
}: {
  approach: BrainstormApproach
  selected: boolean
  disabled: boolean
  onPick: () => void
}): React.JSX.Element {
  const { markdown } = useRequiredBrainstormEnv()
  return (
    <div
      className={cn(
        'flex min-w-0 flex-col gap-2 rounded-md border border-border p-3',
        selected && 'border-primary bg-accent'
      )}
      data-brainstorm-approach={approach.id}
    >
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        disabled={disabled}
        onClick={onPick}
        className="flex items-start gap-2 text-left text-sm font-semibold disabled:pointer-events-none"
      >
        <span
          aria-hidden="true"
          className={cn(
            'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border border-input',
            selected ? 'border-primary bg-primary text-primary-foreground' : 'text-transparent'
          )}
        >
          <span className="size-1.5 rounded-full bg-current" />
        </span>
        <span className="min-w-0 flex-1">
          {approach.title}
          {approach.recommended ? (
            <Badge variant="outline" className="ml-2">
              {translate('components.chat.brainstorm.recommended', 'Recommended')}
            </Badge>
          ) : null}
        </span>
      </button>
      <div className="text-muted-foreground">
        <BrainstormMarkdown text={approach.summary_md} />
      </div>
      {approach.pros.length > 0 ? (
        <ul className="m-0 list-disc pl-4 text-xs">
          {approach.pros.map((pro) => (
            <li key={pro}>{pro}</li>
          ))}
        </ul>
      ) : null}
      {approach.cons.length > 0 ? (
        <ul className="m-0 list-disc pl-4 text-xs text-muted-foreground">
          {approach.cons.map((con) => (
            <li key={con}>
              {translate('components.chat.brainstorm.consPrefix', 'Con: {{text}}', { text: con })}
            </li>
          ))}
        </ul>
      ) : null}
      {approach.sources.length > 0 ? (
        <ul className="m-0 flex list-none flex-wrap gap-x-3 gap-y-1 p-0 text-xs">
          {approach.sources.map((source) => (
            <li key={source.url}>
              <button
                type="button"
                className="text-primary underline-offset-2 hover:underline"
                onClick={() => markdown.onOpenLink(source.url)}
              >
                {source.title}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

/** The approaches the agent proposes: pick one, optionally say why, and Pick sends it. */
export function BrainstormApproachesCard({
  stepId,
  step
}: {
  stepId: string
  step: BrainstormStepOf<'approaches'>
}): React.JSX.Element {
  const { actions } = useRequiredBrainstormEnv()
  const draft = useBrainstormDraft<ApproachesDraft>(stepId, 'approaches', {}, parseDraft)
  const [submitting, setSubmitting] = useState(false)
  const pick = step.approaches.some((approach) => approach.id === draft.value.pick)
    ? (draft.value.pick ?? null)
    : null
  const submit = (): void => {
    if (pick === null) {
      return
    }
    const comment = draft.value.comment?.trim() ?? ''
    setSubmitting(true)
    draft.discard()
    void actions
      .submit(stepId, { kind: 'approaches', pick, ...(comment === '' ? {} : { comment }) })
      .finally(() => setSubmitting(false))
  }
  return (
    <BrainstormCardFrame
      stepId={stepId}
      title={step.title}
      {...(step.intro_md === undefined ? {} : { introMd: step.intro_md })}
      footer={
        <>
          <span className="text-xs text-muted-foreground">
            {pick === null
              ? translate('components.chat.brainstorm.pickHint', 'Pick one approach to continue.')
              : ''}
          </span>
          <Button type="button" size="sm" disabled={pick === null || submitting} onClick={submit}>
            {translate('components.chat.brainstorm.pick', 'Pick')}
          </Button>
        </>
      }
    >
      <div
        role="radiogroup"
        aria-label={step.title}
        className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3"
      >
        {step.approaches.map((approach) => (
          <ApproachChoice
            key={approach.id}
            approach={approach}
            selected={pick === approach.id}
            disabled={submitting}
            onPick={() => draft.update({ ...draft.value, pick: approach.id })}
          />
        ))}
      </div>
      <Textarea
        rows={2}
        value={draft.value.comment ?? ''}
        disabled={submitting}
        placeholder={translate('components.chat.brainstorm.commentOptional', 'Comment (optional)')}
        aria-label={translate('components.chat.brainstorm.commentOptional', 'Comment (optional)')}
        onChange={(event) => draft.update({ ...draft.value, comment: event.target.value })}
      />
    </BrainstormCardFrame>
  )
}
