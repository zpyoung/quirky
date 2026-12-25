import { TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { AgentSessionFailureKind } from '../../../../../shared/agent-session-failure'
import type { RenderItemOf } from '../chat-turns'
import { useChatErrorActions } from './chat-error-actions'

/** The host starts these chats no more, however often a person asks. */
const FINAL_FAILURES: ReadonlySet<string> = new Set<AgentSessionFailureKind>([
  'chatLimitReached',
  'extraToolsOffered',
  'isolationUnavailable'
])

/** The row a failed start or an agent exit leaves in the transcript, in the words the host wrote. */
export function ErrorRow({ item }: { item: RenderItemOf<'status'> }): React.JSX.Element {
  const actions = useChatErrorActions()
  const { failure } = item.body
  const onRestart = failure && FINAL_FAILURES.has(failure.kind) ? undefined : actions?.onRestart
  const onOpenInTerminal = actions?.onOpenInTerminal
  return (
    <div
      role="alert"
      className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-card px-3 py-2 text-sm text-card-foreground"
    >
      <div className="flex items-start gap-2">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
        <span className="min-w-0 [overflow-wrap:anywhere]">{item.body.text}</span>
      </div>
      {(onRestart || onOpenInTerminal) && (
        <div className="flex flex-wrap gap-2 pl-6">
          {onRestart && (
            <Button type="button" variant="outline" size="xs" onClick={onRestart}>
              {translate('components.chat.turn.errorRestart', 'Restart')}
            </Button>
          )}
          {onOpenInTerminal && (
            <Button type="button" variant="outline" size="xs" onClick={onOpenInTerminal}>
              {translate('components.chat.turn.errorOpenInTerminal', 'Open in terminal')}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
