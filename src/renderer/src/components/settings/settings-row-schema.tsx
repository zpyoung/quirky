import type React from 'react'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { SearchableSetting } from './SearchableSetting'
import {
  NumberField,
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSwitchRow
} from './SettingsFormControls'
import type { SettingsSearchEntry } from './settings-search'

export type SettingRowProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  forceVisible?: boolean
}

type SettingRowSpec<Value> = {
  /** Title, description and keywords; a function so the row follows the UI language. */
  copy: () => SettingsSearchEntry
  /** Visible text when it differs from the searchable description; null shows none. */
  rowDescription?: (() => string) | null
  read: (settings: GlobalSettings) => Value
  write: (value: Value) => Partial<GlobalSettings>
  id?: string
  className?: string
}

type NumberRowSpec = SettingRowSpec<number> &
  Pick<React.ComponentProps<typeof NumberField>, 'defaultValue' | 'min' | 'max' | 'step' | 'suffix'>

type SegmentedRowSpec<Value extends string | number> = SettingRowSpec<Value> &
  Pick<React.ComponentProps<typeof SettingsSegmentedControl<Value>>, 'size'> & {
    options: () => React.ComponentProps<typeof SettingsSegmentedControl<Value>>['options']
    alignTop?: boolean
  }

type SettingRow = ((props: SettingRowProps) => React.JSX.Element) & {
  /** The searchable copy, for panes that filter rows before mounting them. */
  copy: () => SettingsSearchEntry
}

/** Builds a searchable row bound to one setting; `render` supplies the control. */
function settingRow<Value>(
  { copy, rowDescription, read, write, id, className }: SettingRowSpec<Value>,
  render: (row: {
    label: string
    description: string | undefined
    value: Value
    save: (value: Value) => void
  }) => React.JSX.Element
): SettingRow {
  function SettingRow({
    settings,
    updateSettings,
    forceVisible
  }: SettingRowProps): React.JSX.Element {
    const entry = copy()
    return (
      <SearchableSetting
        title={entry.title}
        description={entry.description}
        keywords={entry.keywords}
        id={id}
        className={className}
        forceVisible={forceVisible}
      >
        {render({
          label: entry.title,
          description:
            rowDescription === undefined ? entry.description : (rowDescription?.() ?? undefined),
          value: read(settings),
          save: (value) => void updateSettings(write(value))
        })}
      </SearchableSetting>
    )
  }
  return Object.assign(SettingRow, { copy })
}

export function switchRow(spec: SettingRowSpec<boolean>): SettingRow {
  return settingRow(spec, ({ label, description, value, save }) => (
    <SettingsSwitchRow
      label={label}
      description={description}
      checked={value}
      onChange={() => save(!value)}
    />
  ))
}

/** `NumberField` clamps to `min` and `max` before it saves. */
export function numberRow({
  defaultValue,
  min,
  max,
  step,
  suffix,
  ...spec
}: NumberRowSpec): SettingRow {
  return settingRow(spec, ({ label, description, value, save }) => (
    <NumberField
      label={label}
      description={description ?? ''}
      value={value}
      defaultValue={defaultValue}
      min={min}
      max={max}
      step={step}
      suffix={suffix}
      onChange={save}
    />
  ))
}

export function segmentedRow<Value extends string | number>({
  options,
  size,
  alignTop,
  ...spec
}: SegmentedRowSpec<Value>): SettingRow {
  return settingRow(spec, ({ label, description, value, save }) => (
    <SettingsRow
      label={label}
      description={description}
      alignTop={alignTop}
      control={
        <SettingsSegmentedControl<Value>
          ariaLabel={label}
          size={size}
          value={value}
          onChange={(next) => next !== value && save(next)}
          options={options()}
        />
      }
    />
  ))
}
