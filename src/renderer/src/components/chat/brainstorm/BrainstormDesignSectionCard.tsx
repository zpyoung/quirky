import { useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import { stepBlockId } from '../../../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import type { BrainstormStepOf } from '../../../../../shared/agent-session-brainstorm/brainstorm-steps'
import { HtmlFrame } from '../panels/view-render/HtmlFrame'
import { BrainstormCardFrame } from './BrainstormCardFrame'
import { BrainstormDiagram, BrainstormMarkdown } from './BrainstormMarkdown'
import { BrainstormThread } from './BrainstormThread'
import { useRequiredBrainstormEnv } from './brainstorm-env'
import { useBrainstormDraft } from './use-brainstorm-draft'

type DesignDraft = { comment?: string }

const DesignDraftSchema = z.object({ comment: z.string().optional() })

function parseDraft(raw: unknown): DesignDraft | null {
  const parsed = DesignDraftSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

/** One to three design sections with a thread each, and the owner's verdict on them. */
export function BrainstormDesignSectionCard({
  stepId,
  step
}: {
  stepId: string
  step: BrainstormStepOf<'design-section'>
}): React.JSX.Element {
  const { actions } = useRequiredBrainstormEnv()
  const draft = useBrainstormDraft<DesignDraft>(stepId, 'design-section', {}, parseDraft)
  const [submitting, setSubmitting] = useState(false)
  const verdict = (value: 'looks-right' | 'needs-changes'): void => {
    const comment = draft.value.comment?.trim() ?? ''
    setSubmitting(true)
    draft.discard()
    void actions
      .submit(stepId, {
        kind: 'design-section',
        verdict: value,
        ...(comment === '' ? {} : { comment })
      })
      .finally(() => setSubmitting(false))
  }
  return (
    <BrainstormCardFrame
      stepId={stepId}
      title={step.title}
      meta={translate(
        'components.chat.brainstorm.designProgress',
        'Design {{index}} of {{total}}',
        {
          index: step.index,
          total: step.total
        }
      )}
      {...(step.intro_md === undefined ? {} : { introMd: step.intro_md })}
      footer={
        <>
          <span />
          <div className="flex gap-2" role="group" aria-label={step.title}>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={submitting}
              onClick={() => verdict('needs-changes')}
            >
              {translate('components.chat.brainstorm.verdictNeedsChanges', 'Needs changes')}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={submitting}
              onClick={() => verdict('looks-right')}
            >
              {translate('components.chat.brainstorm.verdictLooksRight', 'Looks right')}
            </Button>
          </div>
        </>
      }
    >
      {step.sections.map((section) => (
        <div
          key={section.id}
          data-brainstorm-section={section.id}
          className="flex min-w-0 flex-col gap-2"
        >
          <h4 className="text-sm font-semibold">{section.title}</h4>
          {section.body_md ? <BrainstormMarkdown text={section.body_md} /> : null}
          {section.body_html ? (
            <HtmlFrame
              html={section.body_html}
              interactive={false}
              height={200}
              title={section.title}
            />
          ) : null}
          {section.diagram ? <BrainstormDiagram source={section.diagram} /> : null}
          <BrainstormThread blockId={stepBlockId(stepId, section.id)} />
        </div>
      ))}
      <Textarea
        rows={2}
        value={draft.value.comment ?? ''}
        disabled={submitting}
        placeholder={translate(
          'components.chat.brainstorm.verdictNote',
          'Add a note for the agent (optional)'
        )}
        aria-label={translate(
          'components.chat.brainstorm.verdictNote',
          'Add a note for the agent (optional)'
        )}
        onChange={(event) => draft.update({ comment: event.target.value })}
      />
    </BrainstormCardFrame>
  )
}
