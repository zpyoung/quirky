import type { GlobalSettings } from '../../../../shared/global-settings-types'
import {
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSubsectionHeader
} from './SettingsFormControls'
import { SearchableSetting } from './SearchableSetting'
import { translate } from '@/i18n/i18n'
import { TerminalCursorBlinkRow, TerminalCursorOpacityRow } from './terminal-setting-rows'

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
