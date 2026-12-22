// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import {
  buildPreviewAppearanceOptions,
  buildPreviewTerminalOptions
} from './preview-terminal-options'

const SETTINGS = {
  terminalFontSize: 17,
  terminalFontFamily: 'Fira Code',
  terminalFontWeight: 500,
  terminalFontWeightBold: 800,
  terminalCursorStyle: 'bar',
  terminalCursorBlink: false,
  terminalLineHeight: 1.4,
  terminalWordSeparator: ' ()[]',
  terminalScrollSensitivity: 3
} as unknown as GlobalSettings

describe('buildPreviewAppearanceOptions', () => {
  it('carries the user terminal appearance a pane would apply', () => {
    const options = buildPreviewAppearanceOptions(SETTINGS, false)
    expect(options.fontSize).toBe(17)
    expect(options.fontFamily).toContain('Fira Code')
    expect(options.fontWeight).toBe(500)
    expect(options.fontWeightBold).toBe(800)
    expect(options.cursorStyle).toBe('bar')
    expect(options.cursorBlink).toBe(false)
    expect(options.lineHeight).toBe(1.4)
    expect(options.wordSeparator).toBe(' ()[]')
    expect(options.scrollSensitivity).toBe(3)
    // Why: a bar cursor's inactive style must not become xterm's block outline.
    expect(options.cursorInactiveStyle).toBe('bar')
  })

  it('enables macOptionIsMeta only for the resolved full Option-as-Alt', () => {
    expect(buildPreviewAppearanceOptions(SETTINGS, true).macOptionIsMeta).toBe(true)
    expect(buildPreviewAppearanceOptions(SETTINGS, false).macOptionIsMeta).toBe(false)
  })

  it('falls back to pane defaults with no settings hydrated', () => {
    const options = buildPreviewAppearanceOptions(null, false)
    expect(options.fontSize).toBe(14)
    expect(options.cursorBlink).toBe(true)
  })
})

describe('buildPreviewTerminalOptions', () => {
  const base = {
    settings: SETTINGS,
    macOptionIsMeta: false,
    theme: null,
    themeMode: 'dark' as const,
    cols: 100,
    rows: 30,
    scrollback: 1000
  }

  // #10754: the dashboard preview renders the agent's live buffer, so it has to reproduce the same
  // contrast floor the pane used or a Powerline statusline looks different in the popout.
  it('mirrors the automatic contrast floor when no override is set', () => {
    expect(
      buildPreviewTerminalOptions({
        ...base,
        theme: { background: '#1e242a' }
      }).minimumContrastRatio
    ).toBe(3)
    expect(
      buildPreviewTerminalOptions({
        ...base,
        theme: { background: '#ffffff' },
        themeMode: 'light'
      }).minimumContrastRatio
    ).toBe(4.5)
  })

  it('honors the user contrast override, clamped to xterm range', () => {
    expect(
      buildPreviewTerminalOptions({
        ...base,
        settings: { ...SETTINGS, terminalMinimumContrastRatio: 1 }
      }).minimumContrastRatio
    ).toBe(1)
    expect(
      buildPreviewTerminalOptions({
        ...base,
        settings: { ...SETTINGS, terminalMinimumContrastRatio: 0 }
      }).minimumContrastRatio
    ).toBe(1)
  })

  it('keeps the advertised kitty default at the requested size', () => {
    const options = buildPreviewTerminalOptions(base)
    expect(options.vtExtensions?.kittyKeyboard).toBe(true)
    expect(options.cols).toBe(100)
  })
})
