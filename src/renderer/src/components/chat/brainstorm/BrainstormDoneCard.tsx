import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { activateAndRevealWorktree } from '@/lib/worktree-activation'
import type { BrainstormStepOf } from '../../../../../shared/agent-session-brainstorm/brainstorm-steps'
import { BrainstormMarkdown } from './BrainstormMarkdown'
import { useRequiredBrainstormEnv } from './brainstorm-env'

/** The closing card: what the agent says about the hand-off, and a link to the new worktree. */
export function BrainstormDoneCard({
  stepId,
  step
}: {
  stepId: string
  step: BrainstormStepOf<'done'>
}): React.JSX.Element {
  const { state } = useRequiredBrainstormEnv()
  const worktreeId = state?.handedOff?.worktreeId
  return (
    <section
      aria-label={step.title}
      data-brainstorm-step={stepId}
      data-brainstorm-state="done"
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card px-4 py-3 text-card-foreground"
    >
      <h3 className="text-sm font-semibold">{step.title}</h3>
      <BrainstormMarkdown text={step.message_md} />
      {worktreeId ? (
        <div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => activateAndRevealWorktree(worktreeId)}
          >
            {translate('components.chat.brainstorm.openWorktree', 'Open the worktree')}
          </Button>
        </div>
      ) : null}
    </section>
  )
}
