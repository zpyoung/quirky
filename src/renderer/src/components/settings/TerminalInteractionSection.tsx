import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { RotateCcw } from 'lucide-react'
import { Button } from '../ui/button'
import { Label } from '../ui/label'
import { ScrollSpeedSlider } from './TerminalScrollSpeedSlider'
import { SettingsSubsectionHeader, SettingsSwitchRow } from './SettingsFormControls'
import { SearchableSetting } from './SearchableSetting'
import { matchesSettingsSearch } from './settings-search'
import { getTerminalScrollOnUserInputSearchEntry } from './terminal-pane-appearance-search'
import { getTerminalRightClickToPasteSearchEntry } from './terminal-windows-search'
import { OSC52_CLIPBOARD_SETTING_ID } from '../terminal-pane/osc52-clipboard-setting-anchor'
import { isMacPlatform } from '../terminal-pane/terminal-link-open-hints'
import { translate } from '@/i18n/i18n'
import {
  DEFAULT_TERMINAL_FAST_SCROLL_SENSITIVITY,
  DEFAULT_TERMINAL_SCROLL_SENSITIVITY,
  normalizeTerminalFastScrollSensitivity,
  normalizeTerminalScrollSensitivity,
  resolveTerminalScrollOnUserInput
} from '@/lib/pane-manager/pane-terminal-options'
import {
  TERMINAL_TUI_MOUSE_WHEEL_MULTIPLIER,
  normalizeTerminalTuiMouseWheelMultiplier
} from '@/lib/pane-manager/pane-terminal-mouse-wheel'
import { catalogEntry } from './settings-search-catalog'
import { switchRow } from './settings-row-schema'

const ScrollOnUserInputRow = switchRow({
  copy: () => ({
    ...getTerminalScrollOnUserInputSearchEntry()[0],
    title: translate(
      'components.settings.TerminalInteraction.scrollOnUserInput',
      'Scroll to Bottom on Input'
    )
  }),
  rowDescription: () =>
    translate(
      'components.settings.TerminalInteraction.scrollOnUserInputDescription',
      'Typing or pasting while scrolled up jumps to the latest output. Turn off to keep your place.'
    ),
  read: (settings) => resolveTerminalScrollOnUserInput(settings.terminalScrollOnUserInput),
  write: (terminalScrollOnUserInput) => ({ terminalScrollOnUserInput })
})

const TerminalFocusFollowsMouseRow = switchRow({
  copy: () =>
    catalogEntry('auto.components.settings.TerminalPane.', {
      title: ['8eefeaa3da', 'Focus Follows Mouse'],
      description: [
        '9129b7e805',
        'Hovering a terminal pane activates it without needing to click.'
      ],
      extraKeywords: ['focus', 'follows', 'mouse', 'hover', 'pane', 'ghostty', 'active']
    }),
  read: (settings) => settings.terminalFocusFollowsMouse,
  write: (terminalFocusFollowsMouse) => ({ terminalFocusFollowsMouse })
})

const TerminalClipboardOnSelectRow = switchRow({
  copy: () =>
    catalogEntry('auto.components.settings.TerminalPane.', {
      title: ['902f5dee1f', 'Copy on Select'],
      description: [
        'components.settings.TerminalInteraction.copyOnSelectDescription',
        'Automatically copy text you select in a terminal or chat to the clipboard.'
      ],
      extraKeywords: [
        'clipboard',
        'copy',
        'select',
        'selection',
        'highlight',
        'chat',
        'auto',
        'automatic',
        'x11',
        'linux',
        'gnome',
        'paste'
      ]
    }),
  read: (settings) => settings.terminalClipboardOnSelect,
  write: (terminalClipboardOnSelect) => ({ terminalClipboardOnSelect })
})

const TerminalCopyTrimsGutterRow = switchRow({
  copy: () =>
    catalogEntry('components.settings.TerminalInteraction.', {
      title: ['copyTrimsGutter', 'Trim Gutter on Copy'],
      description: [
        'copyTrimsGutterDescription',
        'Drop the left gutter agent output is painted behind, so copied text is not indented. Only the indent every selected line shares is removed.'
      ],
      extraKeywords: [
        'clipboard',
        'copy',
        'gutter',
        'indent',
        'margin',
        'leading',
        'whitespace',
        'spaces',
        'selection',
        'paste'
      ]
    }),
  read: (settings) => settings.terminalCopyTrimsGutter,
  write: (terminalCopyTrimsGutter) => ({ terminalCopyTrimsGutter })
})

const TerminalAllowOsc52ClipboardRow = switchRow({
  copy: () =>
    catalogEntry('auto.components.settings.TerminalPane.', {
      title: ['3338dcf8c1', 'Allow TUI Clipboard Writes (OSC 52)'],
      description: [
        '69c64a479c',
        'Let Zellij, tmux, Neovim, fzf, and Grok copy to the system clipboard over the PTY (including over SSH).'
      ],
      extraKeywords: [
        'osc 52',
        'osc52',
        'clipboard',
        'zellij',
        'tmux',
        'neovim',
        'nvim',
        'fzf',
        'grok',
        'ssh',
        'remote',
        'copy',
        'paste'
      ]
    }),
  rowDescription: () =>
    translate(
      'auto.components.settings.TerminalPane.6e6480a7df',
      'Let programs in the terminal (Zellij, tmux, Neovim, fzf, Grok, SSH) copy to your system clipboard.'
    ),
  read: (settings) => settings.terminalAllowOsc52Clipboard,
  write: (terminalAllowOsc52Clipboard) => ({ terminalAllowOsc52Clipboard }),
  id: OSC52_CLIPBOARD_SETTING_ID
})

type TerminalInteractionSectionProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  searchQuery: string
}

export function TerminalInteractionSection({
  settings,
  updateSettings,
  searchQuery
}: TerminalInteractionSectionProps): React.JSX.Element {
  // Why: the context-menu escape hatch is gated on the Control key on every
  // platform (see use-terminal-pane-context-menu), so macOS wording is
  // "Control-click" while Windows/Linux keep "Ctrl+right-click".
  const isMac = isMacPlatform()
  const rightClickPasteDescription = isMac
    ? translate(
        'auto.components.settings.TerminalInteractionSection.567633ff50',
        'Right-click pastes the clipboard into the terminal. Control-click to open the context menu.'
      )
    : translate(
        'auto.components.settings.TerminalPane.af0c3b6e39',
        'Right-click pastes the clipboard into the terminal. Use Ctrl+right-click to open the context menu.'
      )
  const rightClickPasteSwitchDescription = isMac
    ? translate(
        'auto.components.settings.TerminalInteractionSection.c64497148a',
        'Right-click pastes the clipboard. Control-click opens the context menu.'
      )
    : translate(
        'auto.components.settings.TerminalPane.16753eea48',
        'Right-click pastes the clipboard. Ctrl+right-click opens the context menu.'
      )
  return (
    <section key="pane-interaction" className="space-y-3">
      <SettingsSubsectionHeader
        title={translate(
          'auto.components.settings.TerminalPane.45721f3e67',
          'Terminal Interaction'
        )}
        description={translate(
          'auto.components.settings.TerminalPane.96fe15def8',
          'Scrolling, mouse, and clipboard behavior for terminal panes.'
        )}
      />

      <div className="divide-y divide-border/40">
        <SearchableSetting
          title={translate(
            'auto.components.settings.TerminalPane.scrollSpeed.title',
            'Scroll Speed'
          )}
          description={translate(
            'auto.components.settings.TerminalPane.scrollSpeed.description',
            'Tune normal terminal scrollback, fast modifier scrolling, and full-screen TUI wheel speed.'
          )}
          keywords={[
            'terminal',
            'scroll',
            'scrolling',
            'speed',
            'wheel',
            'mouse',
            'trackpad',
            'tui',
            'opencode',
            'fast scroll'
          ]}
        >
          <div className="space-y-3 py-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-0.5">
                <Label>
                  {translate(
                    'auto.components.settings.TerminalPane.scrollSpeed.title',
                    'Scroll Speed'
                  )}
                </Label>
                <p className="max-w-xl text-xs text-muted-foreground">
                  {translate(
                    'auto.components.settings.TerminalPane.scrollSpeed.helper',
                    'Adjust how wheel input feels in scrollback and in mouse-aware terminal apps.'
                  )}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() =>
                  updateSettings({
                    terminalScrollSensitivity: DEFAULT_TERMINAL_SCROLL_SENSITIVITY,
                    terminalFastScrollSensitivity: DEFAULT_TERMINAL_FAST_SCROLL_SENSITIVITY,
                    terminalTuiScrollSensitivity: TERMINAL_TUI_MOUSE_WHEEL_MULTIPLIER
                  })
                }
              >
                <RotateCcw className="size-3.5" />
                {translate('auto.components.settings.TerminalPane.scrollSpeed.reset', 'Reset')}
              </Button>
            </div>
            <div className="grid gap-3 md:grid-cols-3">
              <ScrollSpeedSlider
                label={translate(
                  'auto.components.settings.TerminalPane.scrollSpeed.normal',
                  'Normal'
                )}
                description={translate(
                  'auto.components.settings.TerminalPane.scrollSpeed.normalDescription',
                  'Scrollback wheel multiplier.'
                )}
                value={normalizeTerminalScrollSensitivity(settings.terminalScrollSensitivity)}
                min={0.5}
                max={3}
                step={0.05}
                suffix="x"
                onChange={(value) =>
                  updateSettings({
                    terminalScrollSensitivity: normalizeTerminalScrollSensitivity(value)
                  })
                }
              />
              <ScrollSpeedSlider
                label={translate('auto.components.settings.TerminalPane.scrollSpeed.fast', 'Fast')}
                description={translate(
                  'auto.components.settings.TerminalPane.scrollSpeed.fastDescription',
                  'Extra multiplier while scrolling with a modifier key.'
                )}
                value={normalizeTerminalFastScrollSensitivity(
                  settings.terminalFastScrollSensitivity
                )}
                min={1}
                max={10}
                step={0.5}
                suffix="x"
                onChange={(value) =>
                  updateSettings({
                    terminalFastScrollSensitivity: normalizeTerminalFastScrollSensitivity(value)
                  })
                }
              />
              <ScrollSpeedSlider
                label={translate('auto.components.settings.TerminalPane.scrollSpeed.tui', 'TUI')}
                description={translate(
                  'auto.components.settings.TerminalPane.scrollSpeed.tuiDescription',
                  'Discrete wheel reports for full-screen terminal apps.'
                )}
                value={normalizeTerminalTuiMouseWheelMultiplier(
                  settings.terminalTuiScrollSensitivity
                )}
                min={1}
                max={10}
                step={1}
                suffix="x"
                onChange={(value) =>
                  updateSettings({
                    terminalTuiScrollSensitivity: normalizeTerminalTuiMouseWheelMultiplier(value)
                  })
                }
              />
            </div>
          </div>
        </SearchableSetting>

        <ScrollOnUserInputRow settings={settings} updateSettings={updateSettings} />

        {matchesSettingsSearch(searchQuery, getTerminalRightClickToPasteSearchEntry()) ? (
          <SearchableSetting
            title={translate(
              'auto.components.settings.TerminalPane.9c178cf8aa',
              'Right-click to paste'
            )}
            description={rightClickPasteDescription}
            keywords={['terminal', 'right click', 'paste', 'context menu']}
          >
            <SettingsSwitchRow
              label={translate(
                'auto.components.settings.TerminalPane.9c178cf8aa',
                'Right-click to paste'
              )}
              description={rightClickPasteSwitchDescription}
              checked={settings.terminalRightClickToPaste}
              onChange={() =>
                updateSettings({
                  terminalRightClickToPaste: !settings.terminalRightClickToPaste
                })
              }
            />
          </SearchableSetting>
        ) : null}

        <TerminalFocusFollowsMouseRow settings={settings} updateSettings={updateSettings} />

        <TerminalClipboardOnSelectRow settings={settings} updateSettings={updateSettings} />

        <TerminalCopyTrimsGutterRow settings={settings} updateSettings={updateSettings} />

        <TerminalAllowOsc52ClipboardRow settings={settings} updateSettings={updateSettings} />
      </div>
    </section>
  )
}
