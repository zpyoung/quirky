import { RotateCw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { PaneProcessExit } from './pty-connection-types'

export function TerminalProcessExitOverlay({
  processExit,
  onRestart,
  onClose
}: {
  processExit: PaneProcessExit
  onRestart: () => void
  onClose: () => void
}): React.JSX.Element {
  const title = translate(
    'auto.components.terminal.pane.TerminalProcessExitOverlay.failedTitle',
    'Terminal exited'
  )
  const detail = translate(
    'auto.components.terminal.pane.TerminalProcessExitOverlay.failedDetail',
    'The shell process ended with exit code {{code}}. Its output is preserved.'
  ).replace('{{code}}', String(processExit.exitCode))

  return (
    <div className="pointer-events-none absolute inset-0 z-40 flex items-end justify-center p-4">
      <div
        role="alert"
        className="pointer-events-auto flex w-full max-w-md flex-col gap-3 rounded-lg border border-border bg-card p-4 text-card-foreground shadow-xs"
      >
        <div className="space-y-1">
          <div className="text-sm font-medium text-foreground">{title}</div>
          <div className="text-xs text-muted-foreground">{detail}</div>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            <X />
            {translate('auto.components.terminal.pane.TerminalProcessExitOverlay.close', 'Close')}
          </Button>
          <Button type="button" size="sm" onClick={onRestart}>
            <RotateCw />
            {translate(
              'auto.components.terminal.pane.TerminalProcessExitOverlay.restart',
              'Restart'
            )}
          </Button>
        </div>
      </div>
    </div>
  )
}
