import { translate } from '@/i18n/i18n'
import {
  HostNotificationSettingsSchema,
  type HostNotificationSettings
} from '../../../../shared/host-notification-settings'
import { HostOwnedSettingsNotice } from './HostOwnedSettingsNotice'
import { NotificationSettingToggle } from './NotificationSettingToggle'
import {
  useRemoteSettingsProjection,
  type RemoteSettingsProjectionState
} from './use-host-owned-settings'

function projectHostNotifications(
  settings: Record<string, unknown>
): RemoteSettingsProjectionState<HostNotificationSettings> {
  const result = HostNotificationSettingsSchema.safeParse(settings.hostNotifications)
  return result.success ? { state: 'ready', values: result.data } : { state: 'unsupported' }
}

export function HostNotificationsPane({
  environmentId,
  hostName
}: {
  environmentId: string
  hostName: string
}): React.JSX.Element {
  const { settings, update } = useRemoteSettingsProjection<
    HostNotificationSettings,
    { hostNotifications: Partial<HostNotificationSettings> }
  >({ environmentId, hostName, project: projectHostNotifications })
  const values = settings.state === 'ready' ? settings.values : null
  return (
    <div className="space-y-1">
      <HostOwnedSettingsNotice state={settings.state} hostName={hostName} />
      <NotificationSettingToggle
        label={translate('components.settings.notifications.server.enable', 'Phone alerts')}
        description={translate(
          'components.settings.notifications.server.enableDescription',
          'Allow {{host}} to send alerts to its paired phones. This does not change alerts on this Mac.',
          { host: hostName }
        )}
        checked={values?.enabled === true}
        disabled={!values}
        onToggle={() => {
          if (values) {
            void update({ hostNotifications: { enabled: !values.enabled } })
          }
        }}
      />
      <NotificationSettingToggle
        label={translate(
          'components.settings.notifications.server.agentNeedsInput',
          'Agent needs input'
        )}
        description={translate(
          'components.settings.notifications.server.agentNeedsInputDescription',
          'Send a phone alert when an agent is waiting for a reply or permission.'
        )}
        checked={values?.agentNeedsInput === true}
        disabled={!values?.enabled}
        onToggle={() => {
          if (values?.enabled) {
            void update({ hostNotifications: { agentNeedsInput: !values.agentNeedsInput } })
          }
        }}
      />
    </div>
  )
}
