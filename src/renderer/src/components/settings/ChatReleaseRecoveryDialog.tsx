import { useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { ChatReleaseApi } from '../../../../shared/chat-plugin/chat-release-status'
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

type ChatReleaseRecoveryDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  api: ChatReleaseApi
  failedVersion: string
  restoredVersion: string
}

/** Confirms reloading the window onto the restored Chat release; agents keep running. */
export function ChatReleaseRecoveryDialog({
  open,
  onOpenChange,
  api,
  failedVersion,
  restoredVersion
}: ChatReleaseRecoveryDialogProps): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)

  const recover = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await api.recoverWindow()
    } catch (cause) {
      setError(
        translate(
          'components.chatPlugin.plugins.updateFailed',
          'Couldn’t update Chat: {{reason}}',
          {
            reason: cause instanceof Error ? cause.message : String(cause)
          }
        )
      )
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent
        surface="security"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          cancelRef.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {translate(
              'components.chatPlugin.plugins.failedTitle',
              'Chat {{version}} didn’t start cleanly.',
              { version: failedVersion }
            )}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'components.chatPlugin.plugins.failedBody',
              'Reload this window with {{version}} to remove the failed version. Your agents keep running.',
              { version: restoredVersion }
            )}
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button
            ref={cancelRef}
            variant="ghost"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            {translate('auto.components.settings.PluginRollbackDialog.cancel', 'Cancel')}
          </Button>
          <Button disabled={busy} onClick={() => void recover()}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            {translate('components.chatPlugin.plugins.reloadWith', 'Reload with Chat {{version}}', {
              version: restoredVersion
            })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
