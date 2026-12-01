import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { activateAndRevealWorktree } from '@/lib/worktree-activation'
import { useAppStore } from '@/store'
import { findWorktreeById } from '@/store/slices/worktree-helpers'
import { useRequiredBrainstormEnv } from './brainstorm-env'

/** The closing card once implementation has started, drawn from the brainstorm's hand-off state so
 *  it does not depend on the agent posting a done step. */
export function BrainstormHandedOffCard({ stepId }: { stepId: string }): React.JSX.Element | null {
  const { state, agentLabel } = useRequiredBrainstormEnv()
  const handedOff = state?.handedOff
  const worktreeId = handedOff?.where === 'worktree' ? handedOff.worktreeId : undefined
  const worktreeName = useAppStore((app) =>
    worktreeId === undefined
      ? undefined
      : findWorktreeById(app.worktreesByRepo, worktreeId)?.displayName
  )
  if (!handedOff) {
    return null
  }
  const place =
    worktreeId === undefined
      ? translate('components.chat.brainstorm.handedOffHere', 'this chat')
      : (worktreeName ??
        translate('components.chat.brainstorm.handedOffNewWorktree', 'the new worktree'))
  const title = translate('components.chat.brainstorm.handedOffTitle', 'Handed off')
  return (
    <section
      aria-label={title}
      data-brainstorm-step={stepId}
      data-brainstorm-state="handed-off"
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card px-4 py-3 text-card-foreground"
    >
      <h3 className="text-sm font-semibold">{title}</h3>
      <p className="text-sm [overflow-wrap:anywhere]">
        {translate(
          'components.chat.brainstorm.handedOffBody',
          '{{agent}} is implementing the spec in {{place}}.',
          { agent: agentLabel, place }
        )}
      </p>
      {worktreeId === undefined ? null : (
        <div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => activateAndRevealWorktree(worktreeId)}
          >
            {translate('components.chat.brainstorm.handedOffOpen', 'Open {{place}}', { place })}
          </Button>
        </div>
      )}
    </section>
  )
}
