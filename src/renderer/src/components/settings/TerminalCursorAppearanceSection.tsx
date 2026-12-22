import type { GlobalSettings } from '../../../../shared/global-settings-types'
import {
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSubsectionHeader
} from './SettingsFormControls'
import { SearchableSetting } from './SearchableSetting'
import { translate } from '@/i18n/i18n'
import { catalogEntry } from './settings-search-catalog'
import { numberRow, switchRow } from './settings-row-schema'

const TerminalCursorBlinkRow = switchRow({
  copy: () =>
    catalogEntry('auto.components.settings.TerminalAppearanceSection.', {
      title: ['74736cc9b1', 'Blinking Cursor'],
      description: ['2de6b5a699', 'Uses the blinking variant of the selected cursor shape.'],
      extraKeywords: ['terminal', 'cursor', 'blink']
    }),
  rowDescription: null,
  read: (settings) => settings.terminalCursorBlink,
  write: (terminalCursorBlink) => ({ terminalCursorBlink })
})

const TerminalCursorOpacityRow = numberRow({
  copy: () =>
    catalogEntry('auto.components.settings.TerminalAppearanceSection.', {
      title: ['b9f1804422', 'Cursor Opacity'],
      description: ['04cdf85dec', 'Opacity of the terminal cursor.'],
      extraKeywords: ['terminal', 'cursor', 'opacity', 'transparency']
    }),
  rowDescription: null,
  read: (settings) => settings.terminalCursorOpacity ?? 1,
  write: (terminalCursorOpacity) => ({ terminalCursorOpacity }),
  defaultValue: 1,
  min: 0,
  max: 1,
  step: 0.05,
  suffix: '0-1'
})

type TerminalCursorAppearanceSectionProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function TerminalCursorAppearanceSection({
  settings,
  updateSettings
}: TerminalCursorAppearanceSectionProps): React.JSX.Element {
  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={translate(
          'auto.components.settings.TerminalAppearanceSection.abcb4dd019',
          'Terminal Cursor'
        )}
      />

      <div className="ml-4 divide-y divide-border/40">
        <SearchableSetting
          title={translate(
            'auto.components.settings.TerminalAppearanceSection.db270cc9a9',
            'Cursor Shape'
          )}
          description={translate(
            'auto.components.settings.TerminalAppearanceSection.d455f2ef4f',
            'Default cursor appearance for Quirky terminal panes.'
          )}
          keywords={['terminal', 'cursor', 'bar', 'block', 'underline']}
        >
          {/* Why: Bar/Block/Underline options convey the meaning; helper text pruned. */}
          <SettingsRow
            label={translate(
              'auto.components.settings.TerminalAppearanceSection.db270cc9a9',
              'Cursor Shape'
            )}
            control={
              <SettingsSegmentedControl
                ariaLabel={translate(
                  'auto.components.settings.TerminalAppearanceSection.db270cc9a9',
                  'Cursor Shape'
                )}
                value={settings.terminalCursorStyle}
                onChange={(option) => updateSettings({ terminalCursorStyle: option })}
                options={[
                  {
                    value: 'bar',
                    label: translate(
                      'auto.components.settings.TerminalAppearanceSection.e070e8aeba',
                      'Bar'
                    )
                  },
                  {
                    value: 'block',
                    label: translate(
                      'auto.components.settings.TerminalAppearanceSection.52854a5608',
                      'Block'
                    )
                  },
                  {
                    value: 'underline',
                    label: translate(
                      'auto.components.settings.TerminalAppearanceSection.2e5aec3cf6',
                      'Underline'
                    )
                  }
                ]}
              />
            }
          />
        </SearchableSetting>

        <TerminalCursorBlinkRow settings={settings} updateSettings={updateSettings} />

        <TerminalCursorOpacityRow settings={settings} updateSettings={updateSettings} />
      </div>
    </section>
  )
}
