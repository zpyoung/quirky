import { useEffect, useState } from 'react'
import { toast } from 'sonner'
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
import { activateAiVaultStructuredSession } from '@/lib/activate-ai-vault-structured-session'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type {
  BotLegacyRecord,
  BotsLegacyRecordsResult
} from '../../../../shared/rpc-contract/bots-params'

const LOCAL = { kind: 'local' } as const

export function BotLegacyRecordsDialog({ close }: { close: () => void }): React.JSX.Element {
  const [records, setRecords] = useState<BotLegacyRecord[] | null>(null)
  const [selected, setSelected] = useState<BotLegacyRecord | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let current = true
    void callRuntimeRpc<BotsLegacyRecordsResult>(LOCAL, 'bots.legacyRecords', {})
      .then(({ records }) => {
        if (current) {
          setRecords(records)
        }
      })
      .catch((error: unknown) => {
        if (current) {
          setError(error instanceof Error ? error.message : String(error))
        }
      })
    return () => {
      current = false
    }
  }, [])
  const remove = async () => {
    if (selected === null) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      await callRuntimeRpc(LOCAL, 'bots.legacyPurge', { kind: selected.kind, id: selected.id })
      setRecords((records) => records?.filter(({ id }) => id !== selected.id) ?? null)
      setSelected(null)
      toast.success(translate('components.avatar.bots.legacy.requested', 'Removal requested'))
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) {
          close()
        }
      }}
    >
      <DialogContent surface="security" scrollable>
        <DialogHeader>
          <DialogTitle>
            {translate('components.avatar.bots.legacy.title', 'Review legacy channel data')}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'components.avatar.bots.legacy.description',
              'Quirky cannot tell which of these chats or expired questions came from a channel. Some may be yours. Review each record before removing it.'
            )}
          </DialogDescription>
        </DialogHeader>
        {error === null ? null : (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {selected === null ? (
          <ul className="flex flex-col gap-2">
            {records?.map((record) => (
              <li
                key={`${record.kind}:${record.id}`}
                className="flex flex-col gap-1 rounded-md border border-border p-2"
              >
                <span className="wrap-anywhere text-sm font-medium">{record.title}</span>
                <span className="wrap-anywhere font-mono text-xs text-muted-foreground">
                  {record.id}
                </span>
                <div className="flex flex-wrap gap-2">
                  {record.kind === 'session' ? (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        void activateAiVaultStructuredSession({
                          structuredSession: {
                            workspaceId: record.worktreeId,
                            sessionId: record.id
                          }
                        })
                        close()
                      }}
                    >
                      {translate('components.avatar.bots.legacy.review', 'Open transcript')}
                    </Button>
                  ) : null}
                  <Button size="xs" variant="outline" onClick={() => setSelected(record)}>
                    {translate('components.avatar.bots.legacy.select', 'Review removal')}
                  </Button>
                </div>
              </li>
            ))}
            {records === null && error === null ? (
              <li className="text-sm text-muted-foreground">
                {translate('components.avatar.bots.loading', 'Loading…')}
              </li>
            ) : null}
            {records?.length === 0 ? (
              <li className="text-sm text-muted-foreground">
                {translate(
                  'components.avatar.bots.legacy.empty',
                  'No unattributed records to review.'
                )}
              </li>
            ) : null}
          </ul>
        ) : (
          <div className="flex flex-col gap-1">
            <p className="wrap-anywhere text-sm font-medium">{selected.title}</p>
            <p className="wrap-anywhere font-mono text-xs text-muted-foreground">{selected.id}</p>
            <p className="text-sm text-muted-foreground">
              {selected.kind === 'session'
                ? translate(
                    'components.avatar.bots.legacy.confirmSession',
                    'Permanently remove this chat’s transcript and its approval cards? If anything is still running, Quirky must prove it has stopped before deleting the transcript.'
                  )
                : translate(
                    'components.avatar.bots.legacy.confirmAsk',
                    'Permanently remove this expired question and any copies reopened from it?'
                  )}
            </p>
          </div>
        )}
        <DialogFooter>
          {selected === null ? (
            <Button variant="outline" onClick={close}>
              {translate('components.avatar.bots.legacy.close', 'Close')}
            </Button>
          ) : (
            <>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setSelected(null)
                  setError(null)
                }}
              >
                {translate('components.avatar.bots.cancel', 'Cancel')}
              </Button>
              <Button variant="destructive" disabled={busy} onClick={() => void remove()}>
                {translate('components.avatar.bots.legacy.remove', 'Remove permanently')}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
