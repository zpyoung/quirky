import { Monitor, Server } from 'lucide-react'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/runtime-environments'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { HostCombobox, type HostComboboxOption } from '@/components/host-picker/HostCombobox'
import { getActiveServerModeDescription } from './runtime-environment-host-details'
import { LOCAL_RUNTIME_VALUE, NO_RUNTIME_VALUE } from './runtime-environment-selection'

type RuntimeDefaultHostRowProps = {
  allowLocalRuntime: boolean
  activeValue: string
  environments: PublicKnownRuntimeEnvironment[]
  isBusy: boolean
  onValueChange: (value: string) => void
}

/** "New projects open on": the default host for project creation. */
export function RuntimeDefaultHostRow({
  allowLocalRuntime,
  activeValue,
  environments,
  isBusy,
  onValueChange
}: RuntimeDefaultHostRowProps): React.JSX.Element {
  const savedEnvironments = useAppStore((state) => state.runtimeEnvironments)
  // The saved default can be a host this list leaves out.
  const unlistedActive =
    activeValue !== LOCAL_RUNTIME_VALUE &&
    activeValue !== NO_RUNTIME_VALUE &&
    !environments.some((environment) => environment.id === activeValue)
      ? savedEnvironments.find((environment) => environment.id === activeValue)
      : undefined
  const options = unlistedActive ? [...environments, unlistedActive] : environments
  if (options.length === 0 && allowLocalRuntime && activeValue === LOCAL_RUNTIME_VALUE) {
    // Why a quiet line, not the control: nothing to choose yet, but deep links still land here.
    return (
      <p
        data-settings-section="default-runtime"
        className="scroll-mt-8 text-xs text-muted-foreground"
      >
        {translate(
          'auto.components.settings.serverList.defaultHostEmptyLine',
          'New projects open on this computer until you add a server.'
        )}
      </p>
    )
  }
  const label = translate(
    'auto.components.settings.serverList.defaultHostLabel',
    'New projects open on'
  )
  const choices = options.map<HostComboboxOption>((environment) => ({
    id: environment.id,
    label: environment.name,
    searchText: environment.id,
    content: (
      <>
        <Server />
        <span className="min-w-0 flex-1 truncate">{environment.name}</span>
      </>
    )
  }))
  if (allowLocalRuntime) {
    const localLabel = translate(
      'auto.components.settings.serverList.thisComputer',
      'This computer'
    )
    choices.unshift({
      id: LOCAL_RUNTIME_VALUE,
      label: localLabel,
      content: (
        <>
          <Monitor />
          <span className="flex-1">{localLabel}</span>
        </>
      )
    })
  }
  if (!choices.some((choice) => choice.id === activeValue)) {
    choices.push({
      id: activeValue,
      label:
        activeValue === NO_RUNTIME_VALUE
          ? translate(
              'auto.components.settings.RuntimeEnvironmentsPane.b07070ed3c',
              'No server connected'
            )
          : translate(
              'auto.components.settings.SettingsHostScopePicker.unavailable',
              '{{value0}} (unavailable)',
              { value0: activeValue }
            ),
      disabled: true
    })
  }
  return (
    <div
      data-settings-section="default-runtime"
      className="flex scroll-mt-8 flex-wrap items-center justify-between gap-3"
    >
      <div className="min-w-0 space-y-0.5">
        <div className="text-sm font-medium">{label}</div>
        <p className="text-xs text-muted-foreground">
          {getActiveServerModeDescription(allowLocalRuntime)}
        </p>
      </div>
      <div className="shrink-0">
        <HostCombobox
          value={activeValue}
          options={choices}
          onChange={onValueChange}
          disabled={isBusy}
          size="sm"
          className="w-64"
          ariaLabel={label}
        />
      </div>
    </div>
  )
}
