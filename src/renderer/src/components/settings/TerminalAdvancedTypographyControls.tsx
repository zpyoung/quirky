import type { GlobalSettings } from '../../../../shared/global-settings-types'
import {
  DEFAULT_TERMINAL_FONT_WEIGHT,
  DEFAULT_TERMINAL_FONT_WEIGHT_BOLD,
  TERMINAL_FONT_WEIGHT_MAX,
  TERMINAL_FONT_WEIGHT_MIN,
  TERMINAL_FONT_WEIGHT_STEP,
  normalizeTerminalFontWeight,
  normalizeTerminalFontWeightBold
} from '../../../../shared/terminal-fonts'
import {
  fontFamilyHasKnownLigatures,
  resolveTerminalLigaturesEnabled
} from '../../../../shared/terminal-ligatures'
import { SettingsRow, SettingsSegmentedControl } from './SettingsFormControls'
import { SearchableSetting } from './SearchableSetting'
import { translate } from '@/i18n/i18n'
import { getTerminalAdvancedTypographySearchEntries } from './terminal-typography-search'
import { catalogEntry } from './settings-search-catalog'
import { numberRow } from './settings-row-schema'

const TerminalFontWeightRow = numberRow({
  copy: () => ({
    ...getTerminalAdvancedTypographySearchEntries()[0],
    title: translate('auto.components.settings.TerminalAppearanceSection.4aae5db258', 'Font Weight')
  }),
  rowDescription: null,
  read: (settings) => normalizeTerminalFontWeight(settings.terminalFontWeight),
  write: (weight) => ({ terminalFontWeight: normalizeTerminalFontWeight(weight) }),
  defaultValue: DEFAULT_TERMINAL_FONT_WEIGHT,
  min: TERMINAL_FONT_WEIGHT_MIN,
  max: TERMINAL_FONT_WEIGHT_MAX,
  step: TERMINAL_FONT_WEIGHT_STEP,
  suffix: '100-900'
})

const TerminalFontWeightBoldRow = numberRow({
  copy: () =>
    catalogEntry('auto.components.settings.TerminalAdvancedTypographyControls.', {
      title: ['f5fa1a08f1', 'Bold Font Weight'],
      description: [
        '0e0d1ee15a',
        'Adjust independently from Font Weight. Some fonts map several values to one face, so lower Font Weight or choose another font if bold looks unchanged.'
      ],
      extraKeywords: ['terminal', 'typography', 'weight', 'bold']
    }),
  rowDescription: null,
  read: (settings) => normalizeTerminalFontWeightBold(settings.terminalFontWeightBold),
  write: (weight) => ({ terminalFontWeightBold: normalizeTerminalFontWeightBold(weight) }),
  defaultValue: DEFAULT_TERMINAL_FONT_WEIGHT_BOLD,
  min: TERMINAL_FONT_WEIGHT_MIN,
  max: TERMINAL_FONT_WEIGHT_MAX,
  step: TERMINAL_FONT_WEIGHT_STEP,
  suffix: '100-900'
})

const TerminalLineHeightRow = numberRow({
  copy: () => ({
    ...getTerminalAdvancedTypographySearchEntries()[1],
    title: translate('auto.components.settings.TerminalAppearanceSection.c084eb7d4c', 'Line Height')
  }),
  rowDescription: null,
  read: (settings) => settings.terminalLineHeight,
  write: (terminalLineHeight) => ({ terminalLineHeight }),
  defaultValue: 1,
  min: 1,
  max: 3,
  step: 0.1,
  suffix: '1-3'
})

type TerminalAdvancedTypographyControlsProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

/** Low-frequency terminal typography knobs (weight, line height, ligatures).
 *  Split out of the primary font controls so the default Terminal scan stays
 *  compact while these stay searchable inside the Advanced disclosure. */
export function TerminalAdvancedTypographyControls({
  settings,
  updateSettings
}: TerminalAdvancedTypographyControlsProps): React.JSX.Element {
  const ligaturesEntry = getTerminalAdvancedTypographySearchEntries()[2]

  return (
    <div className="divide-y divide-border/40">
      <TerminalFontWeightRow settings={settings} updateSettings={updateSettings} />

      <TerminalFontWeightBoldRow settings={settings} updateSettings={updateSettings} />

      <TerminalLineHeightRow settings={settings} updateSettings={updateSettings} />

      <SearchableSetting
        title={translate(
          'auto.components.settings.TerminalAppearanceSection.be8da35e7f',
          'Font Ligatures'
        )}
        description={ligaturesEntry.description}
        keywords={ligaturesEntry.keywords}
      >
        <SettingsRow
          label={translate(
            'auto.components.settings.TerminalAppearanceSection.be8da35e7f',
            'Font Ligatures'
          )}
          // Why: "ligatures" is jargon; the per-state gloss tells the user whether
          // Auto resolves on/off for their current font.
          description={
            settings.terminalLigatures === 'on'
              ? translate(
                  'auto.components.settings.TerminalAppearanceSection.7234abcd08',
                  'Always on. Fonts without ligatures simply render as-is.'
                )
              : settings.terminalLigatures === 'off'
                ? translate(
                    'auto.components.settings.TerminalAppearanceSection.04569feb07',
                    'Always off, even for fonts that ship them.'
                  )
                : fontFamilyHasKnownLigatures(settings.terminalFontFamily)
                  ? translate(
                      'auto.components.settings.TerminalAppearanceSection.400e950ca5',
                      'Auto - enabled for "{{value0}}".',
                      { value0: settings.terminalFontFamily }
                    )
                  : translate(
                      'auto.components.settings.TerminalAppearanceSection.4b1f29598e',
                      'Auto - disabled for "{{value0}}".',
                      { value0: settings.terminalFontFamily || 'the current font' }
                    )
          }
          control={
            <SettingsSegmentedControl
              ariaLabel={translate(
                'auto.components.settings.TerminalAppearanceSection.be8da35e7f',
                'Font Ligatures'
              )}
              value={settings.terminalLigatures ?? 'auto'}
              onChange={(option) => updateSettings({ terminalLigatures: option })}
              options={[
                {
                  value: 'auto',
                  label: translate(
                    'auto.components.settings.TerminalAppearanceSection.bc9ff84d61',
                    'Auto'
                  )
                },
                {
                  value: 'on',
                  label: translate(
                    'auto.components.settings.TerminalAppearanceSection.84bd22f2cd',
                    'On'
                  )
                },
                {
                  value: 'off',
                  label: translate(
                    'auto.components.settings.TerminalAppearanceSection.870377082f',
                    'Off'
                  )
                }
              ]}
            />
          }
        />
        <p className="sr-only" aria-live="polite">
          {translate(
            'auto.components.settings.TerminalAppearanceSection.31f6e61085',
            'Ligatures are currently'
          )}{' '}
          {resolveTerminalLigaturesEnabled(settings.terminalLigatures, settings.terminalFontFamily)
            ? translate('auto.components.settings.TerminalAppearanceSection.4e7d41a9f0', 'enabled')
            : translate(
                'auto.components.settings.TerminalAppearanceSection.4415beb958',
                'disabled'
              )}
          .
        </p>
      </SearchableSetting>
    </div>
  )
}
