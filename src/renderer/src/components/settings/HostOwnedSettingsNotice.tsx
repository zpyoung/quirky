import { translate } from '@/i18n/i18n'
import type { HostOwnedSettingsState } from './use-host-owned-settings'

/** Why a server's setting cannot be shown yet; null once its values are ready. */
export function HostOwnedSettingsNotice({
  state,
  hostName
}: {
  state: HostOwnedSettingsState['state']
  hostName: string | null
}): React.JSX.Element | null {
  if (state === 'ready') {
    return null
  }
  const host =
    hostName ?? translate('components.settings.hostScope.fallbackServerName', 'this server')
  return (
    <p className="text-xs text-muted-foreground" role="status">
      {state === 'unsupported'
        ? translate(
            'components.settings.hostOwned.unsupported',
            'Update Quirky on {{host}} to change this setting here.',
            { host }
          )
        : state === 'error'
          ? translate(
              'components.settings.hostOwned.loadFailed',
              'Could not load this setting from {{host}}.',
              { host }
            )
          : translate('components.settings.hostOwned.loading', 'Loading from {{host}}…', { host })}
    </p>
  )
}
