import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { BotDeliveryView } from '../../../../shared/bots/bot-delivery-types'
import type { BotsGetResult } from '../../../../shared/rpc-contract/bots-params'
import {
  MERCURY_PROFILE_BLOCK_VALUES,
  MERCURY_TRIGGER_BLOCK_VALUES,
  mercuryBlockText
} from '../../../../shared/mercury-profiles'
import { decideBotDelivery } from './use-bots-state'

type Action = 'retry' | 'discard' | 'confirm'

function when(at: number): string {
  return new Date(at).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })
}

/** Why admission held it, in words when it is a Mercury refusal this build knows. */
function refusalText(code: string): string {
  const known = [...MERCURY_PROFILE_BLOCK_VALUES, ...MERCURY_TRIGGER_BLOCK_VALUES].find(
    (value) => value === code
  )
  return known === undefined ? code : mercuryBlockText(known)
}

function stateLine(delivery: BotDeliveryView): string {
  switch (delivery.state) {
    case 'ready':
    case 'retry':
      if (delivery.reason?.startsWith('refused:')) {
        return translate('components.avatar.bots.deliveryRefused', 'Held: {{reason}}', {
          reason: refusalText(delivery.reason.slice('refused:'.length))
        })
      }
      return delivery.state === 'retry'
        ? translate('components.avatar.bots.deliveryRetry', 'Retrying after {{reason}}', {
            reason: delivery.reason ?? 'a failed start'
          })
        : translate('components.avatar.bots.deliveryReady', 'Waiting')
    case 'leased':
    case 'dispatching':
      return translate('components.avatar.bots.deliverySending', 'Sending')
    case 'unknown':
      return translate(
        'components.avatar.bots.deliveryUnknown',
        'Might have run; Quirky won’t send it again on its own'
      )
    case 'dead':
      return translate(
        'components.avatar.bots.deliveryDead',
        'Stopped after {{attempts}} tries: {{reason}}',
        { attempts: delivery.attempts, reason: delivery.reason ?? 'unknown error' }
      )
    case 'accepted':
      return translate('components.avatar.bots.deliveryAccepted', 'Delivered')
    case 'cancelled':
      return translate('components.avatar.bots.deliveryCancelled', 'Discarded')
  }
}

function actionsFor(delivery: BotDeliveryView): Action[] {
  switch (delivery.state) {
    case 'dead':
      return ['retry', 'discard']
    case 'unknown':
      return ['confirm', 'retry', 'discard']
    case 'ready':
    case 'retry':
      return ['discard']
    default:
      return []
  }
}

function actionLabel(action: Action, delivery: BotDeliveryView): string {
  switch (action) {
    case 'retry':
      return delivery.state === 'unknown'
        ? translate('components.avatar.bots.deliverySendAgain', 'Send again')
        : translate('components.avatar.bots.deliveryRetryNow', 'Retry')
    case 'discard':
      return translate('components.avatar.bots.deliveryDiscard', 'Discard')
    case 'confirm':
      return translate('components.avatar.bots.deliveryConfirm', 'It ran')
  }
}

/**
 * A bot's waiting and stopped deliveries, when Quirky will next wake it, and your decision on any
 * that stopped. Nothing here sends on its own: Retry and Send again queue it for the next pass.
 * Hidden on hosts too old to report deliveries.
 */
export function BotDeliveriesSettings({
  detail
}: {
  detail: BotsGetResult
}): React.JSX.Element | null {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const deliveries = detail.deliveries
  if (deliveries === undefined) {
    return null
  }
  const { bot } = detail
  const paused = bot.paused || detail.allPaused
  async function decide(delivery: BotDeliveryView, action: Action): Promise<void> {
    setBusy(delivery.id)
    setError(null)
    try {
      await decideBotDelivery(bot.id, delivery.id, action)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(null)
    }
  }
  return (
    <section className="flex flex-col gap-1.5" data-testid="bot-settings-deliveries">
      <h3 className="text-xs font-medium text-muted-foreground">
        {translate('components.avatar.bots.deliveries', 'Wakes and deliveries')}
      </h3>
      <p className="text-muted-foreground" data-testid="bot-next-wake">
        {paused
          ? translate(
              'components.avatar.bots.deliveriesPaused',
              'Paused. Due wakes wait here and nothing new is sent.'
            )
          : detail.nextWakeAt == null
            ? translate('components.avatar.bots.noNextWake', 'Nothing is set to wake it.')
            : translate('components.avatar.bots.nextWake', 'Next wake {{at}}', {
                at: when(detail.nextWakeAt)
              })}
      </p>
      {deliveries.length === 0 ? (
        <p className="text-muted-foreground">
          {translate('components.avatar.bots.noDeliveries', 'Nothing waiting to be delivered.')}
        </p>
      ) : (
        deliveries.map((delivery) => (
          <div
            key={delivery.id}
            className="flex items-center gap-2"
            data-testid="bot-delivery"
            data-state={delivery.state}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate">{delivery.title}</span>
              <span className="block truncate text-muted-foreground">
                {stateLine(delivery)}
                {delivery.availableAt === null || delivery.availableAt <= Date.now()
                  ? ''
                  : ` · ${when(delivery.availableAt)}`}
              </span>
            </span>
            {actionsFor(delivery).map((action) => (
              <Button
                key={action}
                size="xs"
                variant={action === 'discard' ? 'ghost' : 'outline'}
                disabled={busy === delivery.id}
                onClick={() => void decide(delivery, action)}
              >
                {actionLabel(action, delivery)}
              </Button>
            ))}
          </div>
        ))
      )}
      {error === null ? null : (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </section>
  )
}
