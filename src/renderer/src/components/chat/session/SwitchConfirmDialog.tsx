import { useRef } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import type { AgentSessionSwitchBackgroundSummary } from '../../../../../shared/rpc-contract/structured-agent-session-switch-params'
import { useChatAppearanceScopeProps } from '../chat-appearance-style'

export type SwitchConfirmPrompt = { kind: 'approval' | 'question'; text: string }

/** What a switch would interrupt, from the host's `busy` answer or from the chat's own state. */
export type SwitchConfirmFacts = {
  turnRunning: boolean
  background: readonly AgentSessionSwitchBackgroundSummary[]
  pendingPrompts: readonly SwitchConfirmPrompt[]
}

export type SwitchConfirmDialogProps = SwitchConfirmFacts & {
  open: boolean
  fromLabel: string
  toLabel: string
  submitting: boolean
  /** Stops what runs, carrying any pending request over, and switches. */
  onConfirm: () => void
  /** Leaves the chat on its harness with everything still running. */
  onCancel: () => void
}

function backgroundKindWords(kind: AgentSessionSwitchBackgroundSummary['kind']): string {
  switch (kind) {
    case 'subagent':
      return translate('components.chat.session.switchBackgroundSubagent', 'Subagent')
    case 'shell':
      return translate('components.chat.session.switchBackgroundShell', 'Shell')
    case 'task':
      return translate('components.chat.session.switchBackgroundTask', 'Task')
  }
}

function titleWords(facts: SwitchConfirmFacts, from: string): string {
  if (facts.pendingPrompts.length > 0) {
    return translate('components.chat.session.switchPendingTitle', '{{from}} is waiting on you', {
      from
    })
  }
  return facts.background.length > 0
    ? translate('components.chat.session.switchBackgroundTitle', 'Background work will stop')
    : translate('components.chat.session.switchTurnTitle', '{{from}} is still working', { from })
}

function confirmWords(facts: SwitchConfirmFacts, submitting: boolean): string {
  if (submitting) {
    return translate('components.chat.session.switchWorking', 'Switching…')
  }
  return facts.pendingPrompts.length > 0
    ? translate('components.chat.session.switchCarryOver', 'Switch and carry it over')
    : translate('components.chat.session.switchStop', 'Stop and switch')
}

/**
 * Asks once before a harness switch interrupts work: a running turn, background work, or a request
 * waiting on the person. Cancel leaves the chat exactly as it was.
 */
export function SwitchConfirmDialog(props: SwitchConfirmDialogProps): React.JSX.Element {
  const { open, fromLabel, toLabel, submitting, onConfirm, onCancel } = props
  const confirmButton = useRef<HTMLButtonElement>(null)
  const scope = useChatAppearanceScopeProps()
  const vars = { from: fromLabel, to: toLabel }
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !submitting && onCancel()}>
      <DialogContent
        {...scope}
        showCloseButton={false}
        data-switch-confirm=""
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          confirmButton.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>{titleWords(props, fromLabel)}</DialogTitle>
          <DialogDescription asChild>
            <div className="flex flex-col gap-3">
              {props.turnRunning ? (
                <p>
                  {translate(
                    'components.chat.session.switchTurnBody',
                    'Stop this turn and switch to {{to}}? What {{from}} has written so far stays in the chat and goes to {{to}}.',
                    vars
                  )}
                </p>
              ) : null}
              {props.background.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  <p>
                    {translate(
                      'components.chat.session.switchBackgroundBody',
                      'Switching to {{to}} stops what {{from}} is running:',
                      vars
                    )}
                  </p>
                  <ul aria-label={translate('components.chat.session.switchRunning', 'Will stop')}>
                    {props.background.map((task, index) => (
                      <li key={`${task.kind}:${task.label}:${index}`} className="text-foreground">
                        {backgroundKindWords(task.kind)}:{' '}
                        <span className={task.kind === 'shell' ? 'font-mono text-chat-code' : ''}>
                          {task.label}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <p className="text-xs">
                    {translate(
                      'components.chat.session.switchBackgroundNote',
                      'Their results so far go to {{to}}.',
                      vars
                    )}
                  </p>
                </div>
              ) : null}
              {props.pendingPrompts.length > 0 ? (
                <div className="flex flex-col gap-2">
                  {props.pendingPrompts.map((prompt, index) => (
                    <pre
                      key={`${prompt.kind}:${index}`}
                      data-switch-pending={prompt.kind}
                      className="max-h-40 overflow-auto rounded-md border border-border bg-muted px-2 py-1 font-mono text-chat-code whitespace-pre-wrap text-foreground scrollbar-sleek"
                    >
                      {prompt.text}
                    </pre>
                  ))}
                  <p>
                    {translate(
                      'components.chat.session.switchPendingBody',
                      "Switching cancels {{from}}'s request. {{to}} gets it as an open item and asks again under its own permissions.",
                      vars
                    )}
                  </p>
                </div>
              ) : null}
            </div>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={submitting} onClick={onCancel}>
            {translate('components.chat.session.switchCancel', 'Cancel')}
          </Button>
          <Button ref={confirmButton} type="button" disabled={submitting} onClick={onConfirm}>
            {confirmWords(props, submitting)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
