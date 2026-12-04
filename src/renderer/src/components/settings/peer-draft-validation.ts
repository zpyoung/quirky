import {
  isPeerNameSyntax,
  peerNameCollidesWithHarness,
  peerNameIsConsultSubcommand,
  type SavedPeer
} from '../../../../shared/consult/consult-saved-peer'
import { translate } from '@/i18n/i18n'

/** Why a peer name can't be saved, or null when it can. The harness and subcommand checks apply only
 *  when `nameChanged`, so a peer saved before a name was reserved can still be edited. */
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
  if (nameChanged && peerNameIsConsultSubcommand(name)) {
    return translate(
      'components.settings.peers.nameIsSubcommand',
      '"{{name}}" is a quirky consult command, so it can\'t name a peer. Pick another name.',
      { name }
    )
  }
  if (peers.some((peer) => peer.id !== editingId && peer.name === name)) {
    return translate('components.settings.peers.nameTaken', 'Another peer already has this name.')
  }
  return null
}
