// Quirky mobile design tokens — matches desktop graphite light and dark palettes.
// All screen files should import from here instead of using inline hex values.

import type { PeerColorToken } from '../../../src/shared/consult/consult-saved-peer'
import type { AppThemePalette } from '../../../src/shared/app-theme-palette'
import type { WorktreeTagColor } from '../../../src/shared/worktree-tags/worktree-tag-types'

export type MobileColorScheme = 'light' | 'dark'

const darkColors = {
  bgBase: '#0c0d0f',
  bgPanel: '#16171b',
  bgRaised: '#22242b',
  borderSubtle: '#24262c',
  editorSurface: '#16171b',
  // The chat composer: one lifted box whose round controls sit a step above it.
  composerSurface: '#16171b',
  composerBorder: 'rgba(236, 238, 242, 0.08)',
  composerControl: '#22242b',
  // A picked skill inside the composer's text.
  skillToken: '#5fd0d6',
  skillTokenSurface: 'rgba(95, 208, 214, 0.2)',
  // Your own message: desktop's --chat-user-surface over --background, hairline border, strong text.
  chatUserSurface: '#252b33',
  chatUserBorder: 'rgba(236, 238, 242, 0.08)',
  chatForegroundStrong: '#eceef2',

  textPrimary: '#eceef2',
  textSecondary: '#a0a6b1',
  textMuted: '#8a909b',

  // Crisp near-white surface for the single primary action on a screen (the
  // worktree FAB). Brighter than textPrimary so it reads as a solid button, not
  // disabled chrome, while staying monochrome (STYLEGUIDE: color is for state).
  surfaceBright: '#eceef2',

  accent: '#5fd0d6',
  // Text/icon color on a filled accent button, where the muted
  // textPrimary would lack contrast against the saturated fill.
  onAccent: '#0c0d0f',

  statusBlue: '#6fb3ff',
  statusGreen: '#4cc38a',
  statusAmber: '#e5b454',
  statusRed: '#ef6b73',
  onStatusRed: '#0c0d0f',
  // Merge CTA fill + its on-fill text, mirroring the desktop ChecksPanel's
  // bg-green-600 "Squash and merge" button (green-600 / white).
  mergeGreen: '#16a34a',
  onMergeGreen: '#ffffff',
  // Merged-PR purple, mirroring the desktop ReviewIcon's purple-400/70 tone.
  statusPurple: '#a78bfa',
  gitDecorationAdded: '#81b88b',
  gitDecorationDeleted: '#c74e39',
  diffAddedBg: 'rgba(63, 185, 80, 0.14)',
  diffDeletedBg: 'rgba(229, 83, 75, 0.14)',
  // Desktop's `--diff-*-gutter`: a tinted row's line-number column.
  diffAddedGutter: 'rgba(129, 184, 139, 0.3)',
  diffDeletedGutter: 'rgba(199, 78, 57, 0.32)',
  // Desktop's `--chat-diff-*`: diff text in the chat, mixed toward the foreground so it reads on a
  // tinted row where the git decoration colours would not.
  chatDiffAdded: '#a6f0b0',
  chatDiffRemoved: '#ffb3ad',

  syntaxComment: '#8a909b',
  syntaxKeyword: '#c79bff',
  syntaxString: '#6dd6b4',
  syntaxNumber: '#ff9d7a',
  syntaxType: '#5fd0d6',
  syntaxFunction: '#6fb3ff',
  syntaxVariable: '#eceef2',
  syntaxMeta: '#d6b58c',

  // Terminal WebView background — separate from app chrome
  terminalBg: '#16171b'
}

export type MobilePalette = { readonly [K in keyof typeof darkColors]: string }

const lightColors: MobilePalette = {
  bgBase: '#ffffff',
  bgPanel: '#f6f7f9',
  bgRaised: '#e7e9ef',
  borderSubtle: '#e3e5ea',
  editorSurface: '#ffffff',
  composerSurface: '#ffffff',
  composerBorder: 'rgba(27, 29, 34, 0.11)',
  composerControl: '#e7e9ef',
  skillToken: '#0b6f79',
  skillTokenSurface: 'rgba(20, 128, 138, 0.12)',
  chatUserSurface: '#e4ecf1',
  chatUserBorder: 'rgba(27, 29, 34, 0.09)',
  chatForegroundStrong: '#1b1d22',

  textPrimary: '#1b1d22',
  textSecondary: '#4c525c',
  textMuted: '#5f6671',

  surfaceBright: '#1b1d22',

  accent: '#0b6f79',
  onAccent: '#ffffff',

  statusBlue: '#2f62c0',
  statusGreen: '#167747',
  statusAmber: '#855706',
  statusRed: '#be2e46',
  onStatusRed: '#ffffff',
  mergeGreen: '#16a34a',
  onMergeGreen: '#ffffff',
  statusPurple: '#8250df',
  gitDecorationAdded: '#587c0c',
  gitDecorationDeleted: '#ad0707',
  diffAddedBg: 'rgba(45, 164, 78, 0.12)',
  diffDeletedBg: 'rgba(207, 34, 46, 0.10)',
  diffAddedGutter: 'rgba(45, 164, 78, 0.26)',
  diffDeletedGutter: 'rgba(207, 34, 46, 0.22)',
  chatDiffAdded: '#116329',
  chatDiffRemoved: '#82071e',

  syntaxComment: '#6e7781',
  syntaxKeyword: '#cf222e',
  syntaxString: '#0a3069',
  syntaxNumber: '#0550ae',
  syntaxType: '#0550ae',
  syntaxFunction: '#8250df',
  syntaxVariable: '#953800',
  syntaxMeta: '#6e7781',

  terminalBg: '#16171b'
}

const darkPeerColors: Record<PeerColorToken, string> = {
  'peer-1': '#eb98cf',
  'peer-2': '#a6c56d',
  'peer-3': '#f99c7c',
  'peer-4': '#4ac9ec',
  'peer-5': '#5ad0ac',
  'peer-6': '#d0b194',
  'peer-7': '#cfa1f1',
  'peer-8': '#a9b9cd'
}

const lightPeerColors: Record<PeerColorToken, string> = {
  'peer-1': '#9c3e82',
  'peer-2': '#516b06',
  'peer-3': '#a8421b',
  'peer-4': '#016d86',
  'peer-5': '#0e735a',
  'peer-6': '#7c5b3b',
  'peer-7': '#7d48a1',
  'peer-8': '#526378'
}

// Desktop's token behind each tag color (tag-color-tokens.ts), as main.css resolves it.
const darkTagColors: Record<WorktreeTagColor, string> = {
  red: '#ef6b73',
  orange: '#b4532f',
  amber: '#8a6a1c',
  green: '#3a7d52',
  teal: '#0f7f8a',
  blue: '#3f6fd0',
  purple: '#7b52c6',
  pink: '#a8408a'
}

const lightTagColors: Record<WorktreeTagColor, string> = {
  red: '#be2e46',
  orange: '#a64624',
  amber: '#7a5c12',
  green: '#2f6f45',
  teal: '#0b6f79',
  blue: '#2f62c0',
  purple: '#6c42b8',
  pink: '#962f7a'
}

const darkOnBrightColors = {
  secondary: '#4a4a4a',
  link: '#0f6f78',
  codeBackground: '#c8c8c8'
}

export type MobileOnBrightPalette = { readonly [K in keyof typeof darkOnBrightColors]: string }

const lightOnBrightColors: MobileOnBrightPalette = {
  secondary: '#b4bac4',
  link: '#5fd0d6',
  codeBackground: '#343842'
}

const palettes: Record<MobileColorScheme, MobilePalette> = { dark: darkColors, light: lightColors }
const peerPalettes: Record<MobileColorScheme, Record<PeerColorToken, string>> = {
  dark: darkPeerColors,
  light: lightPeerColors
}
const tagPalettes: Record<MobileColorScheme, Record<WorktreeTagColor, string>> = {
  dark: darkTagColors,
  light: lightTagColors
}
const onBrightPalettes: Record<MobileColorScheme, MobileOnBrightPalette> = {
  dark: darkOnBrightColors,
  light: lightOnBrightColors
}

export function paletteForScheme(scheme: MobileColorScheme): MobilePalette {
  return palettes[scheme]
}

export function peerColorsForScheme(scheme: MobileColorScheme): Record<PeerColorToken, string> {
  return peerPalettes[scheme]
}

export function onBrightColorsForScheme(scheme: MobileColorScheme): MobileOnBrightPalette {
  return onBrightPalettes[scheme]
}

// Live objects rewritten in place on a scheme change; read them at render time, never copy at module scope.
export const colors: MobilePalette = { ...darkColors }

/** A peer's color on its cards and mentions: desktop's `--peer-1`..`--peer-8`. Never the only
 *  marker, since a card always names its peer. */
export const peerColors: Record<PeerColorToken, string> = { ...darkPeerColors }

const tagColors: Record<WorktreeTagColor, string> = { ...darkTagColors }

/** The dot beside a tag's name, which always shows too; a tag with no color is grey. */
export function tagDotColor(color: WorktreeTagColor | null): string {
  return color ? tagColors[color] : colors.textMuted
}

/** On an inverted surface (`colors.textPrimary`), where the current palette's default text would
 *  vanish; its body text is `colors.bgBase`. */
export const onBrightColors: MobileOnBrightPalette = { ...darkOnBrightColors }

let currentScheme: MobileColorScheme = 'dark'
let currentPaletteKey: string = currentScheme
const schemeListeners = new Set<() => void>()

export function getMobileColorScheme(): MobileColorScheme {
  return currentScheme
}

export function getMobilePaletteKey(): string {
  return currentPaletteKey
}

export function applyMobileColorScheme(
  scheme: MobileColorScheme,
  resolved?: { id: string; palette: AppThemePalette }
): void {
  const palette = resolved?.palette
  const key = resolved ? `${scheme}:${resolved.id}` : scheme
  if (key === currentPaletteKey) {
    return
  }
  currentScheme = scheme
  currentPaletteKey = key
  Object.assign(colors, palettes[scheme])
  Object.assign(peerColors, peerPalettes[scheme])
  Object.assign(tagColors, tagPalettes[scheme])
  Object.assign(onBrightColors, onBrightPalettes[scheme])
  if (palette) {
    Object.assign(colors, {
      bgBase: palette.background,
      bgPanel: palette.card,
      bgRaised: palette.raised,
      borderSubtle: palette.border,
      composerSurface: palette.card,
      composerBorder: palette.input,
      composerControl: palette.raised,
      chatUserSurface: palette.hover,
      chatUserBorder: palette.border,
      chatForegroundStrong: palette.foreground,
      textPrimary: palette.foreground,
      textSecondary: palette.foreground,
      textMuted: palette.mutedForeground,
      surfaceBright: palette.foreground,
      accent: palette.link,
      onAccent: palette.background,
      skillToken: palette.link,
      skillTokenSurface: palette.raised
    } satisfies Partial<MobilePalette>)
    Object.assign(onBrightColors, {
      secondary: palette.background,
      link: palette.background,
      codeBackground: palette.foreground
    } satisfies MobileOnBrightPalette)
  }
  for (const listener of schemeListeners) {
    listener()
  }
}

export function subscribeMobileColorScheme(listener: () => void): () => void {
  schemeListeners.add(listener)
  return () => {
    schemeListeners.delete(listener)
  }
}

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24
} as const

export const radii = {
  row: 6,
  card: 14,
  button: 6,
  input: 6,
  camera: 8,
  composer: 24,
  // Attachment thumbnails and file cards inside the composer.
  composerItem: 12
} as const

export const typography = {
  titleSize: 18,
  bodySize: 14,
  metaSize: 12,
  monoFamily: 'monospace' as const
} as const
