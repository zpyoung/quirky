import {
  isPeerNameSyntax,
  peerNameCollidesWithHarness,
  type SavedPeer
} from '../../../../shared/consult/consult-saved-peer'
import { translate } from '@/i18n/i18n'

/** Why a peer name can't be saved, or null when it can. The harness-name check applies only when
 *  `nameChanged`, so a peer saved before a harness took its name can still be edited. */
export function peerNameProblem(
  name: string,
  peers: readonly SavedPeer[],
  editingId: string | null,
  nameChanged: boolean
): string | null {
  if (name === '') {
    return translate('components.settings.peers.nameRequired', 'Give the peer a name.')
  }
  if (!isPeerNameSyntax(name)) {
    return translate(
      'components.settings.peers.nameSyntax',
      'Use 1 to 32 lowercase letters, digits, dashes, or underscores, starting with a letter or digit.'
    )
  }
  if (nameChanged && peerNameCollidesWithHarness(name)) {
    return translate(
      'components.settings.peers.nameIsHarness',
      '"{{name}}" is a harness name, so @@{{name}} would be ambiguous. Pick another name.',
      { name }
    )
  }
  if (peers.some((peer) => peer.id !== editingId && peer.name === name)) {
    return translate('components.settings.peers.nameTaken', 'Another peer already has this name.')
  }
  return null
}
