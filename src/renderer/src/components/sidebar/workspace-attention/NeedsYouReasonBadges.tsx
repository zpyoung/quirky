import React from 'react'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { NeedsYouReason } from '../../../../../shared/workspace-view/needs-you'
import { attentionToneClassName } from './attention-tone'

export function needsYouReasonLabel(reason: NeedsYouReason): string {
  switch (reason) {
    case 'waiting':
      return translate('auto.components.sidebar.NeedsYouReasonBadges.waiting', 'Waiting on you')
    case 'unread':
      return translate('auto.components.sidebar.NeedsYouReasonBadges.unread', 'Unread')
    case 'checks-failing':
      return translate(
        'auto.components.sidebar.NeedsYouReasonBadges.checksFailing',
        'Checks failing'
      )
  }
}

/** Why a card is in the Needs you view; passed to the card as its `reasonBadges` and shown only there. */
export function NeedsYouReasonBadges({
  reasons
}: {
  reasons: readonly NeedsYouReason[]
}): React.JSX.Element {
  return (
    <span className="flex shrink-0 items-center gap-1" data-needs-you-reasons="">
      {reasons.map((reason) => (
        <span
          key={reason}
          className={cn(
            'inline-flex h-4 items-center rounded-[4px] border px-1 text-[10px] leading-none font-medium',
            attentionToneClassName(reason === 'checks-failing' ? 'red' : 'amber')
          )}
        >
          {needsYouReasonLabel(reason)}
        </span>
      ))}
    </span>
  )
}
