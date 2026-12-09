import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { getEmulatorOpeningMode } from '../../../../shared/emulator-opening-preferences'
import { SettingsRow } from './SettingsFormControls'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { translate } from '@/i18n/i18n'
import { simulatorRuntimeLabel } from '@/lib/simulator-runtime-label'

type Device = { name: string; udid: string; runtime?: string; isAvailable?: boolean }
type Props = {
  settings: GlobalSettings
  devices: Device[]
  enabled: boolean
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void>
}
export function EmulatorOpeningSettings({ settings, devices, enabled, updateSettings }: Props) {
  const mode = getEmulatorOpeningMode(settings)
  const fixed = settings.mobileEmulatorDefaultDeviceUdid ?? ''
  const selected = devices.find((device) => device.udid === fixed)
  const missing = fixed && !selected
  return (
    <>
      <SettingsRow
        alignTop
        label={translate(
          'auto.components.settings.EmulatorOpeningSettings.d50f2ce129',
          'When opening'
        )}
        description={translate(
          'auto.components.settings.EmulatorOpeningSettings.b78bffe315',
          'Applies to new emulator tabs on this computer. Existing workspace sessions stay connected.'
        )}
        control={
          <Select
            value={mode}
            disabled={!enabled}
            onValueChange={(value) => {
              if (value === 'last-used' || value === 'ask' || value === 'specific') {
                void updateSettings({ mobileEmulatorOpeningMode: value })
              }
            }}
          >
            <SelectTrigger size="sm" className="w-56 max-w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" align="end">
              <SelectItem value="last-used">
                {translate(
                  'auto.components.settings.EmulatorOpeningSettings.147e28195e',
                  'Last used'
                )}
              </SelectItem>
              <SelectItem value="ask">
                {translate(
                  'auto.components.settings.EmulatorOpeningSettings.b80612e00a',
                  'Ask every time'
                )}
              </SelectItem>
              <SelectItem value="specific">
                {translate(
                  'auto.components.settings.EmulatorOpeningSettings.c7147ba8cc',
                  'Specific device'
                )}
              </SelectItem>
            </SelectContent>
          </Select>
        }
      />
      {mode === 'specific' && (
        <SettingsRow
          alignTop
          label={translate(
            'auto.components.settings.EmulatorOpeningSettings.23129d0396',
            'Default device'
          )}
          description={translate(
            'auto.components.settings.EmulatorOpeningSettings.c333fa06a9',
            'Choose an existing device. A missing or unavailable device prompts for another selection instead of starting a different platform.'
          )}
          control={
            <Select
              value={fixed}
              disabled={!enabled}
              onValueChange={(value) =>
                void updateSettings({ mobileEmulatorDefaultDeviceUdid: value })
              }
            >
              <SelectTrigger size="sm" className="w-56 max-w-full">
                <SelectValue
                  placeholder={translate(
                    'auto.components.settings.EmulatorOpeningSettings.4ec68aefc9',
                    'Choose device'
                  )}
                >
                  {selected
                    ? [selected.name, simulatorRuntimeLabel(selected.runtime)]
                        .filter(Boolean)
                        .join(' · ')
                    : fixed || undefined}
                </SelectValue>
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                {missing && (
                  <SelectItem value={fixed} disabled>
                    {fixed} ·{' '}
                    {translate(
                      'auto.components.settings.EmulatorOpeningSettings.226c339175',
                      'Not found'
                    )}
                  </SelectItem>
                )}
                {devices.map((device) => (
                  <SelectItem
                    key={device.udid}
                    value={device.udid}
                    disabled={device.isAvailable === false}
                    textValue={device.name}
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{device.name}</span>
                      <span className="text-xs text-muted-foreground">
                        {simulatorRuntimeLabel(device.runtime) ?? device.runtime}
                      </span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      )}
    </>
  )
}
