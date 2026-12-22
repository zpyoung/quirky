import {
  DEFAULT_TERMINAL_FONT_WEIGHT,
  DEFAULT_TERMINAL_FONT_WEIGHT_BOLD,
  TERMINAL_FONT_WEIGHT_MAX,
  TERMINAL_FONT_WEIGHT_MIN,
  TERMINAL_FONT_WEIGHT_STEP,
  normalizeTerminalFontWeight,
  normalizeTerminalFontWeightBold
} from '../../../../shared/terminal-fonts'
import { resolveTerminalInlineImagesEnabled } from '../../../../shared/terminal-inline-images-settings'
import { OSC52_CLIPBOARD_SETTING_ID } from '../terminal-pane/osc52-clipboard-setting-anchor'
import { numberRow, switchRow } from './settings-row-schema'
import { catalogEntry } from './settings-search-catalog'
import { getTerminalScrollOnUserInputSearchEntry } from './terminal-pane-appearance-search'
import {
  getTerminalAdvancedTypographySearchEntries,
  getTerminalBoldBrightSearchEntry
} from './terminal-typography-search'
import { translate } from '@/i18n/i18n'
import {
  resolveTerminalBoldBrightColors,
  resolveTerminalScrollOnUserInput
} from '@/lib/pane-manager/pane-terminal-options'

export const TerminalFontWeightRow = numberRow({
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

export const TerminalFontWeightBoldRow = numberRow({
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

export const TerminalLineHeightRow = numberRow({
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

export const TerminalCursorBlinkRow = switchRow({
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

export const TerminalCursorOpacityRow = numberRow({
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

export const ScrollOnUserInputRow = switchRow({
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

export const TerminalFocusFollowsMouseRow = switchRow({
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

export const TerminalClipboardOnSelectRow = switchRow({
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

export const TerminalCopyTrimsGutterRow = switchRow({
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

export const TerminalAllowOsc52ClipboardRow = switchRow({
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

export const TerminalJISYenToBackslashRow = switchRow({
  copy: () =>
    catalogEntry('auto.components.settings.TerminalPane.', {
      title: ['19f4935159', 'JIS Yen (¥) to Backslash (\\\\)'],
      description: [
        '1c337bef4a',
        'Controls whether pressing the JIS Yen (¥) key sends a backslash (\\\\) instead.'
      ],
      extraKeywords: [
        'terminal',
        'yen',
        'backslash',
        'japanese',
        'keyboard',
        'mac',
        'macos',
        'jis',
        'intl'
      ]
    }),
  rowDescription: () =>
    translate(
      'auto.components.settings.TerminalPane.4263e940e0',
      'Pressing the JIS Yen (¥) key sends a backslash (\\\\) instead.'
    ),
  read: (settings) => settings.terminalJISYenToBackslash ?? false,
  write: (terminalJISYenToBackslash) => ({ terminalJISYenToBackslash })
})

export const BoldBrightColorsRow = switchRow({
  copy: () => getTerminalBoldBrightSearchEntry()[0],
  read: (settings) => resolveTerminalBoldBrightColors(settings.terminalBoldBrightColors),
  write: (terminalBoldBrightColors) => ({ terminalBoldBrightColors }),
  className: 'py-2'
})

export const TerminalInlineImagesRow = switchRow({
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

export const TerminalDroppedImagesPreviewRow = switchRow({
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

export const TerminalBackgroundOpacityRow = numberRow({
  copy: () =>
    catalogEntry('auto.components.settings.TerminalWindowSection.', {
      title: ['ea7b1a158e', 'Background Opacity'],
      description: ['03acb60aa0', 'Controls the transparency of the terminal background.'],
      extraKeywords: ['opacity', 'transparency', 'background', 'alpha']
    }),
  rowDescription: () =>
    translate(
      'auto.components.settings.TerminalWindowSection.809f37738d',
      'Controls the transparency of the terminal background. 1 is fully opaque, 0 is fully transparent.'
    ),
  read: (settings) => settings.terminalBackgroundOpacity ?? 1,
  write: (terminalBackgroundOpacity) => ({ terminalBackgroundOpacity }),
  defaultValue: 1,
  min: 0,
  max: 1,
  step: 0.05,
  suffix: '0 to 1'
})

export const TerminalPaddingXRow = numberRow({
  copy: () =>
    catalogEntry('auto.components.settings.TerminalWindowSection.', {
      title: ['36b8402015', 'Horizontal Padding'],
      description: ['25e2f8e8e1', 'Horizontal padding around the terminal grid in pixels.'],
      extraKeywords: ['padding', 'horizontal', 'spacing', 'margin']
    }),
  rowDescription: null,
  read: (settings) => settings.terminalPaddingX ?? 4,
  write: (terminalPaddingX) => ({ terminalPaddingX }),
  defaultValue: 4,
  min: 0,
  max: 512,
  step: 1,
  suffix: 'px'
})

export const TerminalPaddingYRow = numberRow({
  copy: () =>
    catalogEntry('auto.components.settings.TerminalWindowSection.', {
      title: ['1afcc1d973', 'Vertical Padding'],
      description: ['1846f6ee6a', 'Vertical padding around the terminal grid in pixels.'],
      extraKeywords: ['padding', 'vertical', 'spacing', 'margin']
    }),
  rowDescription: null,
  read: (settings) => settings.terminalPaddingY ?? 4,
  write: (terminalPaddingY) => ({ terminalPaddingY }),
  defaultValue: 4,
  min: 0,
  max: 512,
  step: 1,
  suffix: 'px'
})
