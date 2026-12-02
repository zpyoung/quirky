import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { BrainstormStepOf } from '../../../../../shared/agent-session-brainstorm/brainstorm-steps'
import { BrainstormCardFrame } from './BrainstormCardFrame'
import { useRequiredBrainstormEnv } from './brainstorm-env'

/** The chat's entry to the spec review: the section list and a button that opens the wide view. */
export function BrainstormSpecReviewCard({
  stepId,
  step
}: {
  stepId: string
  step: BrainstormStepOf<'spec-review'>
}): React.JSX.Element {
  const { state, openSpecReview } = useRequiredBrainstormEnv()
  return (
    <BrainstormCardFrame
      stepId={stepId}
      title={step.title}
      {...(step.intro_md === undefined ? {} : { introMd: step.intro_md })}
      footer={
        <>
          <span className="min-w-0 truncate text-xs text-muted-foreground">
            {state?.specPath ?? ''}
          </span>
          <Button type="button" size="sm" onClick={() => openSpecReview(stepId)}>
            {translate('components.chat.brainstorm.openSpecReview', 'Open spec review')}
          </Button>
        </>
      }
    >
      <ul className="m-0 list-disc pl-5 text-sm">
        {step.sections.map((section) => (
          <li key={section.id}>{section.title}</li>
        ))}
      </ul>
    </BrainstormCardFrame>
  )
}
