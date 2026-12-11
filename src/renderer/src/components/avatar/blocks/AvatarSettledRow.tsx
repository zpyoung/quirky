import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { AvatarLogEntry } from '../../../../../shared/avatar/avatar-types'
import { DecisionActionError } from '../../fork-workstreams/WorkstreamDecisionBatchRow'
import { useAvatarChat } from './avatar-chat-context'
import { useAvatarVerb } from './use-avatar-verb'

function stringField(entry: AvatarLogEntry, key: string): string | null {
  const value = entry.body[key]
  return typeof value === 'string' ? value : null
}

function actionsOf(entry: AvatarLogEntry): string[] {
  const value = entry.body.actions
  return Array.isArray(value)
    ? value.filter((action): action is string => typeof action === 'string')
    : []
}

/**
 * The quiet line for something the avatar settled under one of your confirmed rules, with Reopen.
 * Reopening brings it back to you with what was done; nothing is undone and the rule stays.
 */
export function AvatarSettledRow({
  entry,
  reopened
}: {
  entry: AvatarLogEntry
  reopened: boolean
}): React.JSX.Element {
  const feed = useAvatarChat()
  const verb = useAvatarVerb()
  const itemId = stringField(entry, 'itemId')
  const ruleId = stringField(entry, 'ruleId')
  const title = stringField(entry, 'title')
  const rule = feed?.rules?.rules.find((candidate) => candidate.id === ruleId)
  const actions = actionsOf(entry)
  return (
    <div data-chat-row="avatar-settled" className="flex min-w-0 flex-col gap-1">
      <div
        role="status"
        className="flex min-w-0 items-start gap-2 text-xs text-chat-foreground-faint"
      >
        <Check aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-primary" />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <b className="font-semibold text-chat-foreground">
            {translate('components.avatar.blocks.settled.title', 'Settled for you')}
          </b>
          {title ? ` · ${title}` : ''}
          {rule
            ? ` · ${translate('components.avatar.blocks.settled.underRule', 'under “{{rule}}”', { rule: rule.text })}`
            : ''}
          {actions.length > 0 ? ` · ${actions.join(', ')}` : ''}
        </span>
        {reopened ? (
          <span>{translate('components.avatar.blocks.settled.reopened', 'Reopened')}</span>
        ) : itemId === null ? null : (
          <Button
            type="button"
            variant="link"
            size="xs"
            disabled={verb.pending}
            onClick={() => void verb.run('avatar.reopen', { itemId })}
          >
            {translate('components.avatar.blocks.settled.reopen', 'Reopen')}
          </Button>
        )}
      </div>
      <DecisionActionError error={verb.error} />
    </div>
  )
}
