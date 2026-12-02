import { useMemo } from 'react'
import { translate } from '@/i18n/i18n'
import type { RenderItemOf } from '../chat-turns'
import { BrainstormApproachesCard } from './BrainstormApproachesCard'
import { BrainstormCollapsedStep } from './BrainstormCollapsedStep'
import { BrainstormDesignSectionCard } from './BrainstormDesignSectionCard'
import { BrainstormDoneCard } from './BrainstormDoneCard'
import { BrainstormEditCard } from './BrainstormEditCard'
import { BrainstormHandedOffCard } from './BrainstormHandedOffCard'
import { BrainstormHandOffCard } from './BrainstormHandOffCard'
import { BrainstormMockReviewCard } from './BrainstormMockReviewCard'
import { BrainstormQuestionsCard } from './BrainstormQuestionsCard'
import { BrainstormSpecReviewCard } from './BrainstormSpecReviewCard'
import { useBrainstormEnv } from './brainstorm-env'
import { readBrainstormStep } from './brainstorm-projection'

function PlainStepRow({ title }: { title: string }): React.JSX.Element {
  return (
    <div data-chat-row="brainstorm-step" className="text-xs text-chat-foreground-faint">
      {translate('components.chat.brainstorm.stepFallback', 'Brainstorm: {{title}}', { title })}
    </div>
  )
}

/** A step the agent posted: the open one as a full card, an answered one as a single line. A step
 *  this build cannot read, or a chat with no brainstorm context, is a plain row. */
export function BrainstormStepBlock({
  item
}: {
  item: RenderItemOf<'brainstorm-step'>
}): React.JSX.Element {
  const env = useBrainstormEnv()
  const { body } = item
  const step = useMemo(() => readBrainstormStep(body.step), [body.step])
  if (!env || !step) {
    return <PlainStepRow title={step?.title ?? body.stepId} />
  }
  const { stepId } = body
  if (step.kind === 'done') {
    return <BrainstormDoneCard stepId={stepId} step={step} />
  }
  if (step.kind === 'hand-off' && body.state === 'answered' && env.state?.handedOff) {
    return <BrainstormHandedOffCard stepId={stepId} />
  }
  if (body.state !== 'open') {
    return <BrainstormCollapsedStep item={body} step={step} />
  }
  switch (step.kind) {
    case 'questions':
      return <BrainstormQuestionsCard stepId={stepId} step={step} />
    case 'approaches':
      return <BrainstormApproachesCard stepId={stepId} step={step} />
    case 'mock-review':
      return <BrainstormMockReviewCard stepId={stepId} step={step} />
    case 'design-section':
      return <BrainstormDesignSectionCard stepId={stepId} step={step} />
    case 'spec-review':
      return <BrainstormSpecReviewCard stepId={stepId} step={step} />
    case 'edit-card':
      return <BrainstormEditCard stepId={stepId} step={step} />
    case 'hand-off':
      return <BrainstormHandOffCard stepId={stepId} step={step} />
  }
}
