import { useContext } from 'react'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { PluginApprovalState } from '../../../../shared/plugins/plugin-approval'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { PluginApprovalContext } from './plugin-approval-context'
import { pluginApprovalStateLabel } from './plugin-approval-presentation'

const STATE_CLASS: Record<PluginApprovalState, string> = {
  approved: 'border-status-success-border bg-status-success-background text-status-success',
  pending: 'border-foreground/20 bg-foreground/8 text-foreground',
  changed: 'border-foreground/20 bg-foreground/8 text-foreground',
  declined: 'border-border bg-muted/40 text-muted-foreground'
}

/** Where each of a plugin's agents and chat views stands, with a way to review it. */
export function PluginApprovalRowStatus({
  pluginKey
}: {
  pluginKey: string
}): React.JSX.Element | null {
  const { rows, open } = useContext(PluginApprovalContext)
  const own = rows.filter((row) => row.pluginKey === pluginKey)
  if (own.length === 0) {
    return null
  }
  return (
    <ul className="mt-2 space-y-1">
      {own.map((row) => {
        const { kind, id } = row.subject
        const label =
          kind === 'agent'
            ? translate('auto.components.settings.PluginApproval.agentRow', 'Agent: {{value0}}', {
                value0: row.title
              })
            : translate(
                'auto.components.settings.PluginApproval.viewRow',
                'Chat view: {{value0}}',
                { value0: row.title }
              )
        return (
          <li
            key={`${kind}:${id}`}
            data-approval={`${kind}:${id}`}
            className="flex items-center gap-2 text-xs"
          >
            <span className="min-w-0 flex-1 truncate">{label}</span>
            <Badge variant="outline" className={cn('text-[11px]', STATE_CLASS[row.state])}>
              {pluginApprovalStateLabel(row.state)}
            </Badge>
            <Button
              variant="ghost"
              size="xs"
              aria-label={translate(
                'auto.components.settings.PluginApproval.reviewLabel',
                'Review {{value0}}',
                { value0: label }
              )}
              onClick={() => open({ pluginKey, subject: row.subject })}
            >
              {translate('auto.components.settings.PluginApproval.review', 'Review')}
            </Button>
          </li>
        )
      })}
    </ul>
  )
}
