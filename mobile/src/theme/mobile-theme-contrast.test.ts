import { describe, expect, it } from 'vitest'
import { onBrightColorsForScheme, paletteForScheme, peerColorsForScheme } from './mobile-theme'

function channelLuminance(channel: number): number {
  const value = channel / 255
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

function relativeLuminance(hex: string): number {
  const red = Number.parseInt(hex.slice(1, 3), 16)
  const green = Number.parseInt(hex.slice(3, 5), 16)
  const blue = Number.parseInt(hex.slice(5, 7), 16)
  return (
    0.2126 * channelLuminance(red) +
    0.7152 * channelLuminance(green) +
    0.0722 * channelLuminance(blue)
  )
}

function contrastRatio(foreground: string, background: string): number {
  const lighter = Math.max(relativeLuminance(foreground), relativeLuminance(background))
  const darker = Math.min(relativeLuminance(foreground), relativeLuminance(background))
  return (lighter + 0.05) / (darker + 0.05)
}

describe.each(['dark', 'light'] as const)('mobile text contrast (%s)', (scheme) => {
  const colors = paletteForScheme(scheme)
  const peerColors = peerColorsForScheme(scheme)
  const onBrightColors = onBrightColorsForScheme(scheme)

  it('keeps muted text readable on page, panel, and raised surfaces', () => {
    for (const surface of [colors.bgBase, colors.bgPanel, colors.bgRaised]) {
      expect(contrastRatio(colors.textMuted, surface)).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('keeps secondary text more prominent than muted text', () => {
    expect(contrastRatio(colors.textSecondary, colors.bgPanel)).toBeGreaterThan(
      contrastRatio(colors.textMuted, colors.bgPanel)
    )
  })

  it('keeps your own message readable on its bubble', () => {
    expect(
      contrastRatio(colors.chatForegroundStrong, colors.chatUserSurface)
    ).toBeGreaterThanOrEqual(4.5)
  })

  it("keeps the agent's prose and its muted lines readable on its bubble", () => {
    expect(contrastRatio(colors.textPrimary, colors.chatAgentSurface)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(colors.textMuted, colors.chatAgentSurface)).toBeGreaterThanOrEqual(4.5)
  })

  it('keeps every colour on an inverted surface readable', () => {
    for (const foreground of [colors.bgBase, onBrightColors.secondary, onBrightColors.link]) {
      expect(contrastRatio(foreground, colors.textPrimary)).toBeGreaterThanOrEqual(4.5)
    }
    expect(contrastRatio(colors.bgBase, onBrightColors.codeBackground)).toBeGreaterThanOrEqual(4.5)
  })

  it('keeps the accent, its on-fill text and every status colour readable on standard surfaces', () => {
    for (const surface of [colors.bgBase, colors.bgPanel, colors.bgRaised]) {
      for (const foreground of [
        colors.accent,
        colors.statusBlue,
        colors.statusGreen,
        colors.statusAmber,
        colors.statusRed
      ]) {
        expect(contrastRatio(foreground, surface)).toBeGreaterThanOrEqual(4.5)
      }
    }
    expect(contrastRatio(colors.onAccent, colors.accent)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(colors.onStatusRed, colors.statusRed)).toBeGreaterThanOrEqual(4.5)
  })

  it('keeps every peer color readable as a card name on the chat surfaces', () => {
    for (const peer of Object.values(peerColors)) {
      for (const surface of [colors.bgBase, colors.bgPanel, colors.bgRaised]) {
        expect(contrastRatio(peer, surface)).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
})
