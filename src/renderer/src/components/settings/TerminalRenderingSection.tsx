import type { GlobalSettings } from '../../../../shared/global-settings-types'
import {
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSubsectionHeader
} from './SettingsFormControls'
import { SearchableSetting } from './SearchableSetting'
import { TerminalContrastSetting } from './TerminalContrastSetting'
import { translate } from '@/i18n/i18n'
import { resolveTerminalInlineImagesEnabled } from '../../../../shared/terminal-inline-images-settings'
import { resolveTerminalBoldBrightColors } from '@/lib/pane-manager/pane-terminal-options'
import { getTerminalBoldBrightSearchEntry } from './terminal-typography-search'
import { catalogEntry } from './settings-search-catalog'
import { switchRow } from './settings-row-schema'

const BoldBrightColorsRow = switchRow({
  copy: () => getTerminalBoldBrightSearchEntry()[0],
  read: (settings) => resolveTerminalBoldBrightColors(settings.terminalBoldBrightColors),
  write: (terminalBoldBrightColors) => ({ terminalBoldBrightColors }),
  className: 'py-2'
})

const TerminalInlineImagesRow = switchRow({
  copy: () =>
    catalogEntry('auto.components.settings.TerminalRenderingSection.', {
      title: ['6d4c55bacc', 'Inline Images'],
      description: [
        'fffab5890b',
        'Display images directly in the terminal using SIXEL, iTerm2 (IIP), and Kitty graphics protocols.'
      ],
      extraKeywords: [
        'terminal',
        'image',
        'images',
        'inline',
        'sixel',
        'iterm',
        'iip',
        'kitty',
        'graphics',
        'picture'
      ]
    }),
  read: (settings) => resolveTerminalInlineImagesEnabled(settings.terminalInlineImages),
  write: (terminalInlineImages) => ({ terminalInlineImages }),
  className: 'py-2'
})

const TerminalDroppedImagesPreviewRow = switchRow({
  copy: () =>
    catalogEntry('terminal.recentImages.', {
      title: ['setting', 'Pasted and dropped image previews'],
      description: [
        'settingDescription',
        'Show recent local images in the pane header after you paste or drop them.'
      ],
      extraKeywords: ['terminal', 'paste', 'drop', 'image', 'preview']
    }),
  read: (settings) => settings.terminalDroppedImagesPreview !== false,
  write: (terminalDroppedImagesPreview) => ({ terminalDroppedImagesPreview }),
  className: 'py-2'
})

type TerminalRenderingSectionProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function TerminalRenderingSection({
  settings,
  updateSettings
}: TerminalRenderingSectionProps): React.JSX.Element {
  return (
    <section key="rendering" className="space-y-3">
      <SettingsSubsectionHeader
        title={translate('auto.components.settings.TerminalPane.2fba319f21', 'Rendering')}
        description={translate(
          'auto.components.settings.TerminalPane.72bc9334a0',
          'Terminal renderer behavior for live panes and new panes.'
        )}
      />

      <div className="divide-y divide-border/40">
        <SearchableSetting
          title={translate('auto.components.settings.TerminalPane.c1fc9e9444', 'GPU Acceleration')}
          description={translate(
            'auto.components.settings.TerminalPane.f07dfb4466',
            'Controls whether the terminal uses xterm.js WebGL rendering. Auto tries WebGL when the renderer is supported, with a conservative Linux fallback for software or unknown GPU renderers.'
          )}
          keywords={[
            'terminal',
            'gpu',
            'acceleration',
            'webgl',
            'renderer',
            'rendering',
            'graphics',
            'linux'
          ]}
        >
          <SettingsRow
            label={translate(
              'auto.components.settings.TerminalPane.c1fc9e9444',
              'GPU Acceleration'
            )}
            description={
              settings.terminalGpuAcceleration === 'off'
                ? translate(
                    'auto.components.settings.TerminalPane.fe4acf36c6',
                    'WebGL disabled; DOM renderer for max compatibility.'
                  )
                : settings.terminalGpuAcceleration === 'on'
                  ? translate(
                      'auto.components.settings.TerminalPane.7eaccc1424',
                      'WebGL is always attempted for terminal panes.'
                    )
                  : translate(
                      'auto.components.settings.TerminalPane.e0996d141a',
                      'Auto tries WebGL, with DOM fallback for unsupported or risky renderers.'
                    )
            }
            control={
              <SettingsSegmentedControl
                ariaLabel={translate(
                  'auto.components.settings.TerminalPane.c1fc9e9444',
                  'GPU Acceleration'
                )}
                value={settings.terminalGpuAcceleration ?? 'auto'}
                onChange={(option) => updateSettings({ terminalGpuAcceleration: option })}
                options={[
                  {
                    value: 'auto',
                    label: translate('auto.components.settings.TerminalPane.43c2ff7b0e', 'Auto')
                  },
                  {
                    value: 'on',
                    label: translate('auto.components.settings.TerminalPane.9c0b1c1792', 'On')
                  },
                  {
                    value: 'off',
                    label: translate('auto.components.settings.TerminalPane.3fe1c5bfe0', 'Off')
                  }
                ]}
              />
            }
          />
        </SearchableSetting>

        <TerminalContrastSetting settings={settings} updateSettings={updateSettings} />

        <BoldBrightColorsRow settings={settings} updateSettings={updateSettings} />

        <TerminalInlineImagesRow settings={settings} updateSettings={updateSettings} />
        <TerminalDroppedImagesPreviewRow settings={settings} updateSettings={updateSettings} />
      </div>
    </section>
  )
}
