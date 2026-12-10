import { translate } from '@/i18n/i18n'
import { isWebClientLocation } from './web-client-location'

/** The floating workspace's terminals and notes live on this computer; a browser tab has none. */
export function floatingWorkspaceUnavailableReason(): string | null {
  return isWebClientLocation()
    ? translate(
        'auto.lib.floating.workspace.availability.web',
        'The floating workspace runs on your own computer, so it is only available in the Quirky desktop app.'
      )
    : null
}
