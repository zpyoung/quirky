import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { translate } from '@/i18n/i18n'
import { protocolLabel } from '@/runtime/use-mercury-connections'
import { mercuryProvider, type MercuryConnection } from '../../../../shared/mercury-connections'

export type PendingMercuryConnection = {
  revision: number
  connection: MercuryConnection
  accountLabel: string | null
  apiKey?: string
  hasSavedKey: boolean
  ratesLabel: string
}

type Props = {
  pending: PendingMercuryConnection | null
  busy: boolean
  close: () => void
  confirm: (shareHistory: boolean) => void
}

/**
 * Security-surfaced confirmation before Avatar connects to a provider, account or endpoint:
 * names the exact destination, defaults to a fresh chat while keeping history readable, holds
 * queued messages for review, and records explicit consent.
 */
export function MercuryConnectionReviewDialog({
  pending,
  busy,
  close,
  confirm
}: Props): React.JSX.Element {
  return (
    <Dialog open={pending !== null} onOpenChange={(open) => (open ? undefined : close())}>
      {pending ? (
        <ReviewDialogBody
          key={`${pending.connection.provider}:${pending.connection.accountId ?? ''}:${pending.connection.endpoint ?? ''}:${pending.connection.model}`}
          pending={pending}
          busy={busy}
          close={close}
          confirm={confirm}
        />
      ) : null}
    </Dialog>
  )
}

function ReviewDialogBody({
  pending,
  busy,
  close,
  confirm
}: {
  pending: PendingMercuryConnection
  busy: boolean
  close: () => void
  confirm: (shareHistory: boolean) => void
}): React.JSX.Element {
  const [shareHistory, setShareHistory] = useState(false)
  const [consented, setConsented] = useState(false)
  const { connection } = pending
  const provider = mercuryProvider(connection.provider)
  const destinationName =
    provider.kind === 'account'
      ? `${provider.label} (${pending.accountLabel ?? connection.accountId ?? ''})`
      : provider.kind === 'endpoint'
        ? `${provider.label} (${connection.endpoint ?? ''})`
        : provider.label

  return (
    <DialogContent surface="security" scrollable data-testid="mercury-connection-review-dialog">
      <DialogHeader>
        <DialogTitle>
          {translate('components.mercury-connection.reviewTitle', 'Use {{provider}} · {{model}}?', {
            provider: provider.label,
            model: connection.model
          })}
        </DialogTitle>
        <DialogDescription>
          {translate(
            'components.mercury-connection.reviewBody',
            'Review where Avatar sends your conversation and whether existing chat history is shared.'
          )}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3 text-xs">
        <div className="flex items-center justify-between gap-4">
          <span className="text-muted-foreground">
            {translate('components.mercury-connection.reviewDestination', 'Destination')}
          </span>
          <span className="min-w-0 truncate font-medium text-foreground">{destinationName}</span>
        </div>
        {connection.group ? (
          <div className="flex items-center justify-between gap-4">
            <span className="text-muted-foreground">
              {translate('components.mercury-connection.reviewGroup', 'Group')}
            </span>
            <span className="font-mono text-foreground">{connection.group}</span>
          </div>
        ) : null}
        <div className="flex items-center justify-between gap-4">
          <span className="text-muted-foreground">
            {translate('components.mercury-connection.reviewModel', 'Model')}
          </span>
          <span className="min-w-0 truncate font-mono text-foreground">
            {connection.model} · {protocolLabel(connection.protocol)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-muted-foreground">
            {translate('components.mercury-connection.reviewBilling', 'Billing')}
          </span>
          <span className="text-foreground">{pending.ratesLabel}</span>
        </div>
      </div>

      <fieldset
        className="space-y-2"
        aria-label={translate('components.mercury-connection.historyChoiceLabel', 'Chat history')}
      >
        <label className="flex cursor-pointer items-start gap-2.5 text-sm">
          <input
            type="radio"
            name="mercury-connection-history"
            className="mt-1 accent-primary"
            checked={!shareHistory}
            disabled={busy}
            onChange={() => setShareHistory(false)}
          />
          <span>
            {translate(
              'components.mercury-connection.historyFresh',
              'Start a fresh chat. Keep the old chat readable.'
            )}
          </span>
        </label>
        <label className="flex cursor-pointer items-start gap-2.5 text-sm">
          <input
            type="radio"
            name="mercury-connection-history"
            className="mt-1 accent-primary"
            checked={shareHistory}
            disabled={busy}
            onChange={() => setShareHistory(true)}
          />
          <span>
            {translate(
              'components.mercury-connection.historyShare',
              'Share this conversation with {{destination}}.',
              { destination: destinationName }
            )}
          </span>
        </label>
        <p className="text-xs text-muted-foreground">
          {translate(
            'components.mercury-connection.queuedHeldHint',
            'Queued messages stay on hold until you review them.'
          )}
        </p>
      </fieldset>

      <div className="flex items-start gap-2.5 rounded-md border border-border px-3 py-2.5">
        <Checkbox
          id="mercury-connection-consent-checkbox"
          checked={consented}
          disabled={busy}
          onCheckedChange={(checked) => setConsented(checked === true)}
        />
        <Label
          htmlFor="mercury-connection-consent-checkbox"
          className="cursor-pointer text-xs leading-relaxed font-normal"
        >
          {connection.billing.kind === 'flat'
            ? translate(
                'components.mercury-connection.consentFlat',
                'Allow Avatar to send prompts to {{destination}}.',
                { destination: destinationName }
              )
            : translate(
                'components.mercury-connection.consentToken',
                'Allow Avatar to send prompts to {{destination}} and incur API charges.',
                { destination: destinationName }
              )}
        </Label>
      </div>

      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={close}>
          {translate('components.mercury-profile.cancel', 'Cancel')}
        </Button>
        <Button disabled={busy || !consented} onClick={() => confirm(shareHistory)}>
          {translate('components.mercury-connection.confirmConnection', 'Confirm connection')}
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}
