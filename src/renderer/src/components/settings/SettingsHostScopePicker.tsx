import { HostCombobox } from '@/components/host-picker/HostCombobox'
import { translate } from '@/i18n/i18n'
import { getLocalExecutionHostLabel } from '../../../../shared/execution-host'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/runtime-environments'
import { runtimeTargetEnvironmentId } from '@/runtime/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { SettingsHostScope } from './settings-host-scope'

const LOCAL_VALUE = 'local'
const ENVIRONMENT_VALUE_PREFIX = 'environment:'

type SettingsHostScopePickerProps = {
  scope: SettingsHostScope
  environments: readonly PublicKnownRuntimeEnvironment[]
  onChoose: (choice: RuntimeClientTarget) => void
}

export function shouldShowSettingsHostScopePicker(
  scope: SettingsHostScope,
  environments: readonly PublicKnownRuntimeEnvironment[]
): boolean {
  return environments.length > 0 || scope.target.kind === 'environment'
}

export function SettingsHostScopePicker({
  scope,
  environments,
  onChoose
}: SettingsHostScopePickerProps): React.JSX.Element {
  const scopeEnvironmentId = runtimeTargetEnvironmentId(scope.target)
  const value = scopeEnvironmentId
    ? `${ENVIRONMENT_VALUE_PREFIX}${scopeEnvironmentId}`
    : LOCAL_VALUE
  const options = [
    { id: LOCAL_VALUE, label: getLocalExecutionHostLabel() },
    ...environments
      .filter((environment) => scope.available || environment.id !== scopeEnvironmentId)
      .map((environment) => ({
        id: `${ENVIRONMENT_VALUE_PREFIX}${environment.id}`,
        label: environment.name,
        searchText: environment.id
      })),
    ...(scopeEnvironmentId &&
    (!scope.available || !environments.some(({ id }) => id === scopeEnvironmentId))
      ? [
          {
            id: value,
            label: scope.available
              ? translate(
                  'auto.components.settings.SettingsHostScopePicker.loading',
                  'Loading hosts…'
                )
              : translate(
                  'auto.components.settings.SettingsHostScopePicker.unavailable',
                  '{{value0}} (unavailable)',
                  { value0: scopeEnvironmentId }
                ),
            disabled: true
          }
        ]
      : [])
  ]
  return (
    <div className="flex min-w-0 items-center gap-2 text-settings-detail">
      <HostCombobox
        value={value}
        options={options}
        onChange={(next) =>
          onChoose(
            next.startsWith(ENVIRONMENT_VALUE_PREFIX)
              ? {
                  kind: 'environment',
                  environmentId: next.slice(ENVIRONMENT_VALUE_PREFIX.length)
                }
              : { kind: 'local' }
          )
        }
        size="sm"
        ariaLabel={translate('auto.components.settings.SettingsHostScopePicker.label', 'Host')}
        className="min-w-40"
      />
    </div>
  )
}

/** Shown in place of a host-owned pane whose chosen server is no longer saved. */
export function SettingsHostScopeUnavailableNotice(): React.JSX.Element {
  return (
    <p className="text-sm text-muted-foreground">
      {translate(
        'auto.components.settings.SettingsHostScopePicker.unavailableNotice',
        'This server is no longer saved, so nothing can be shown for it. Choose another host at the top of Settings.'
      )}
    </p>
  )
}
