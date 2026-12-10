import { useId } from 'react'
import { ListChecks } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { AgentJournalPlanItem } from '../../../../../shared/agent-session-journal-v1-items'
import type { RenderItemOf } from '../chat-turns'
import { useChatTurnEnv } from './chat-turn-env'

const STATUS_WORDS: Record<AgentJournalPlanItem['status'], string> = {
  waiting: 'waiting for your decision',
  revised: 'revised',
  approved: 'approved',
  'not-answered': 'not answered'
}

/** A plan version in the turn; it opens the plan panel on that version. */
export function PlanChip({ item }: { item: RenderItemOf<'plan'> }): React.JSX.Element {
  const { onOpenPlan } = useChatTurnEnv()
  const headingId = useId()
  const { version, status, empty, unchanged } = item.body
  const state = empty ? 'empty' : unchanged ? 'unchanged' : STATUS_WORDS[status]
  return (
    <Card
      data-chat-row="plan"
      data-plan-status={status}
      className={cn(
        'min-w-0 flex-row flex-wrap items-center justify-between gap-2 px-4 py-3 shadow-xs',
        status === 'waiting' && 'border-primary'
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <ListChecks aria-hidden="true" className="size-4 shrink-0 text-primary" />
        <h3 id={headingId} className="text-sm font-semibold">
          {translate('components.chat.turn.planVersion', 'Plan v{{version}}', { version })}
          <span className="ml-1 text-xs font-normal text-muted-foreground">· {state}</span>
        </h3>
      </div>
      <Button
        type="button"
        variant={status === 'waiting' ? 'default' : 'outline'}
        size="sm"
        aria-describedby={headingId}
        disabled={onOpenPlan === undefined}
        onClick={() => onOpenPlan?.(version)}
      >
        {translate('components.chat.turn.reviewPlan', 'Review plan')}
      </Button>
    </Card>
  )
}
