import { useRef } from 'react'
import type { RunningPluginAgentChat } from '../../../../shared/plugins/plugin-agent-running-chat'
import { visiblePluginText } from '../../../../shared/plugins/plugin-command-text'
import { translate } from '@/i18n/i18n'
import { Button } from '../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../ui/dialog'

/** Names the chats a plugin change would cut off mid-turn, and asks before it does. */
export function PluginStopChatsDialog({
  chats,
  confirmLabel,
  onAnswer
}: {
  chats: readonly RunningPluginAgentChat[]
  confirmLabel: string
  onAnswer: (stop: boolean) => void
}): React.JSX.Element {
  const keepRef = useRef<HTMLButtonElement>(null)
  return (
    <Dialog open onOpenChange={(open) => !open && onAnswer(false)}>
      <DialogContent
        surface="security"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          keepRef.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {translate(
              'auto.components.settings.PluginStopChatsDialog.title',
              'Stop running chats?'
            )}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'auto.components.settings.PluginStopChatsDialog.description',
              'These chats have a turn running, which this stops. You can still read them.'
            )}
          </DialogDescription>
        </DialogHeader>
        <ul className="scrollbar-sleek max-h-48 space-y-1 overflow-y-auto text-sm">
          {chats.map((chat) => (
            <li key={chat.sessionId} className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate">
                {visiblePluginText(chat.title) ||
                  translate(
                    'auto.components.settings.PluginStopChatsDialog.untitled',
                    'Untitled chat'
                  )}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">{chat.agentName}</span>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button ref={keepRef} variant="ghost" size="sm" onClick={() => onAnswer(false)}>
            {translate('auto.components.settings.PluginStopChatsDialog.keep', 'Keep running')}
          </Button>
          <Button variant="destructive" size="sm" onClick={() => onAnswer(true)}>
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
