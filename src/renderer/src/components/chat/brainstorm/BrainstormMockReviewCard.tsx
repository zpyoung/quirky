import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { parseBrainstormBlockId } from '../../../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import type { BrainstormStepOf } from '../../../../../shared/agent-session-brainstorm/brainstorm-steps'
import { HtmlFrame } from '../panels/view-render/HtmlFrame'
import { BrainstormCardFrame } from './BrainstormCardFrame'
import { useRequiredBrainstormEnv } from './brainstorm-env'

function MockThumbnail({ version }: { version: number }): React.JSX.Element | null {
  const { actions } = useRequiredBrainstormEnv()
  const [html, setHtml] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void actions.readMock(version).then((result) => {
      if (live && result) {
        setHtml(result.html)
      }
    })
    return () => {
      live = false
    }
  }, [actions, version])
  if (html === null) {
    return null
  }
  return (
    <div
      aria-hidden="true"
      className="h-24 w-44 shrink-0 overflow-hidden rounded-md border border-border"
    >
      <div className="pointer-events-none w-[600px] origin-top-left scale-[0.29]">
        <HtmlFrame
          html={html}
          interactive={false}
          height={330}
          title={translate('components.chat.brainstorm.mockThumbnail', 'Mock v{{version}}', {
            version
          })}
        />
      </div>
    </div>
  )
}

/** The chat's entry to the UX review: what the mock holds and a button that opens the wide view. */
export function BrainstormMockReviewCard({
  stepId,
  step
}: {
  stepId: string
  step: BrainstormStepOf<'mock-review'>
}): React.JSX.Element {
  const { actions, state, openUxReview } = useRequiredBrainstormEnv()
  const [submitting, setSubmitting] = useState(false)
  const mock = state?.mocks.find((entry) => entry.version === step.version)
  const pins =
    state?.threads.filter((thread) => {
      const parsed = parseBrainstormBlockId(thread.blockId)
      return parsed?.kind === 'mock' && parsed.version === step.version
    }).length ?? 0
  const skip = (): void => {
    setSubmitting(true)
    void actions
      .submit(stepId, { kind: 'mock-review', verdict: 'skip', visited: [] })
      .finally(() => setSubmitting(false))
  }
  return (
    <BrainstormCardFrame
      stepId={stepId}
      title={translate(
        'components.chat.brainstorm.mockReviewTitle',
        'UX review · mock v{{version}}',
        {
          version: step.version
        }
      )}
      {...(step.intro_md === undefined ? {} : { introMd: step.intro_md })}
      footer={
        <>
          <Button type="button" size="sm" variant="ghost" disabled={submitting} onClick={skip}>
            {translate('components.chat.brainstorm.skipReview', 'Skip review')}
          </Button>
          <Button type="button" size="sm" onClick={() => openUxReview(stepId)}>
            {translate('components.chat.brainstorm.openReview', 'Open review')}
          </Button>
        </>
      }
    >
      <div className="flex items-start gap-3">
        <MockThumbnail version={step.version} />
        <div className="flex min-w-0 flex-col gap-1 text-sm">
          <p>
            {mock
              ? translate(
                  'components.chat.brainstorm.mockCounts',
                  '{{screens}} screens · {{states}} states · {{pins}} pins',
                  { screens: mock.screens, states: mock.states, pins }
                )
              : translate('components.chat.brainstorm.mockPins', '{{pins}} pins', { pins })}
          </p>
          {mock && mock.gaps > 0 ? (
            <p className="text-xs text-muted-foreground">
              {translate(
                'components.chat.brainstorm.mockGaps',
                '{{count}} components have no match in the app yet',
                { count: mock.gaps }
              )}
            </p>
          ) : null}
        </div>
      </div>
    </BrainstormCardFrame>
  )
}
