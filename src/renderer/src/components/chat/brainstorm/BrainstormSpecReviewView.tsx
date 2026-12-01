import { useEffect, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { specBlockId } from '../../../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import { BrainstormMarkdown } from './BrainstormMarkdown'
import { BrainstormThread } from './BrainstormThread'
import { useRequiredBrainstormEnv } from './brainstorm-env'
import { readBrainstormStep } from './brainstorm-projection'
import { splitSpecSections, type SpecSection } from './brainstorm-spec-sections'

/**
 * The wide spec review: each section with a thread, and Sign off or Request changes, which answers
 * the open spec-review step. A signed spec stays readable.
 */
export function BrainstormSpecReviewView({
  stepId,
  onClose
}: {
  stepId: string
  onClose: () => void
}): React.JSX.Element {
  const { actions, state, steps } = useRequiredBrainstormEnv()
  const entry = steps.find((each) => each.body.stepId === stepId)
  const step = entry ? readBrainstormStep(entry.body.step) : null
  const stepSections = step?.kind === 'spec-review' ? step.sections : []
  const answer = entry?.body.answer
  const signed = answer?.kind === 'spec-review' && answer.verdict === 'sign-off'
  const open = entry?.body.state === 'open'
  const revision = entry?.revision
  const [spec, setSpec] = useState<{ markdown: string; path: string } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    void actions.readSpec().then((result) => {
      if (live && result) {
        setSpec(result)
      }
    })
    return () => {
      live = false
    }
  }, [actions, revision])

  const fromFile = spec ? splitSpecSections(spec.markdown, stepSections) : []
  const sections: SpecSection[] =
    fromFile.length > 0
      ? fromFile
      : stepSections.map((section) => ({
          id: section.id,
          title: section.title,
          body: section.body_md
        }))
  const path = spec?.path ?? state?.specPath ?? null

  const decide = (verdict: 'sign-off' | 'changes'): void => {
    setBusy(true)
    void actions
      .submit(stepId, { kind: 'spec-review', verdict })
      .then((ok) => {
        if (ok && verdict === 'changes') {
          onClose()
        }
      })
      .finally(() => setBusy(false))
  }

  return (
    <section
      data-brainstorm-review="spec"
      aria-label={translate('components.chat.brainstorm.specReviewTitle', 'Spec review')}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-3 py-2">
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          <ArrowLeft aria-hidden="true" />
          {translate('components.chat.brainstorm.backToChat', 'Brainstorm chat')}
        </Button>
        <h3 className="text-sm font-semibold">
          {translate('components.chat.brainstorm.specReviewTitle', 'Spec review')}
        </h3>
        {path ? (
          <Badge variant="outline">
            {translate('components.chat.brainstorm.specPathBadge', '{{path}} · local, untracked', {
              path
            })}
          </Badge>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          {signed ? (
            <>
              <Badge variant="outline">
                {translate('components.chat.brainstorm.specSignedOff', 'Signed off')}
              </Badge>
              <Button type="button" size="sm" onClick={onClose}>
                {translate('components.chat.brainstorm.continueToHandOff', 'Continue to hand-off')}
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy || !open}
                onClick={() => decide('changes')}
              >
                {translate('components.chat.brainstorm.requestChanges', 'Request changes')}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={busy || !open}
                onClick={() => decide('sign-off')}
              >
                {translate('components.chat.brainstorm.signOff', 'Sign off')}
              </Button>
            </>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4">
          {sections.map((section) => (
            <article
              key={section.id}
              data-brainstorm-spec-section={section.id}
              className="flex min-w-0 flex-col gap-2 rounded-md border border-transparent p-2 hover:border-border"
            >
              <h4 className="text-sm font-semibold">{section.title}</h4>
              <BrainstormMarkdown text={section.body} />
              {signed ? null : <BrainstormThread blockId={specBlockId(section.id)} />}
            </article>
          ))}
          {signed ? (
            <p className="text-xs text-muted-foreground">
              {translate(
                'components.chat.brainstorm.specSignedNote',
                'Signed specs stay readable; changes now go through Change in the decisions panel.'
              )}
            </p>
          ) : null}
        </div>
      </div>
    </section>
  )
}
