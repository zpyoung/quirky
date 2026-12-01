import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { BrainstormStepOf } from '../../../../../shared/agent-session-brainstorm/brainstorm-steps'
import { BrainstormCardFrame } from './BrainstormCardFrame'
import { useRequiredBrainstormEnv } from './brainstorm-env'

/** The confirmation every decision change goes through: old and new value, and what it redoes. */
export function BrainstormEditCard({
  stepId,
  step
}: {
  stepId: string
  step: BrainstormStepOf<'edit-card'>
}): React.JSX.Element {
  const { actions, state } = useRequiredBrainstormEnv()
  const [deciding, setDeciding] = useState(false)
  const label = state?.decisions.find((decision) => decision.id === step.decision_id)?.label
  const decide = (decision: 'confirm' | 'cancel'): void => {
    setDeciding(true)
    void actions.confirmEdit(stepId, decision).finally(() => setDeciding(false))
  }
  return (
    <BrainstormCardFrame
      stepId={stepId}
      title={translate('components.chat.brainstorm.changeTitle', 'Change "{{decision}}"?', {
        decision: label ?? step.title
      })}
      {...(step.intro_md === undefined ? {} : { introMd: step.intro_md })}
      footer={
        <>
          <span />
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={deciding}
              onClick={() => decide('cancel')}
            >
              {translate('components.chat.brainstorm.changeCancel', 'Cancel')}
            </Button>
            <Button type="button" size="sm" disabled={deciding} onClick={() => decide('confirm')}>
              {translate('components.chat.brainstorm.changeConfirm', 'Confirm change')}
            </Button>
          </div>
        </>
      }
    >
      <p className="text-sm [overflow-wrap:anywhere]">
        <s className="text-muted-foreground">{step.from}</s> → <b>{step.to}</b>
      </p>
      {step.invalidates.length > 0 ? (
        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          <p>{translate('components.chat.brainstorm.changeRedoes', 'This redoes:')}</p>
          <ul className="m-0 list-disc pl-5">
            {step.invalidates.map((entry) => (
              <li key={`${entry.step_id ?? ''}:${entry.label}`}>{entry.label}</li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {translate('components.chat.brainstorm.changeRedoesNothing', 'Nothing else is redone.')}
        </p>
      )}
    </BrainstormCardFrame>
  )
}
