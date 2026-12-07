import type { ConsultSendRoute } from '../../../../../shared/consult/consult-send-route'
import { translate } from '@/i18n/i18n'
import type { ConsultActions, OwnerSendImages } from './use-consult'

function refusalText(reason: Extract<ConsultSendRoute, { kind: 'refused' }>['reason']): string {
  return reason === 'debate-usage'
    ? translate(
        'components.chat.composer.debateUsage',
        'Use /debate @@peer [rounds] <topic>, with a topic after the peer.'
      )
    : translate('components.chat.composer.debateNoImages', 'Remove the images to start a debate')
}

/**
 * Sends a draft the consult route claimed: a debate or the owner's consult, never the lead's plain
 * send. A malformed `/debate` is reported through `onError` and resolves false at once; otherwise it
 * reports whether the host took it, a refusal already shown as a toast.
 */
export function sendConsultRoute(input: {
  route: ConsultSendRoute
  text: string
  images: OwnerSendImages
  actions: Pick<ConsultActions, 'ownerSend' | 'debateStart'>
  onError: (message: string) => void
}): false | Promise<boolean> {
  const { route } = input
  switch (route.kind) {
    case 'refused':
      input.onError(refusalText(route.reason))
      return false
    case 'debate':
      return input.actions.debateStart(route.debate)
    case 'owner-send':
      return input.actions.ownerSend(input.text, input.images)
  }
}
