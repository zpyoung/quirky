import type { AppColorMode } from './app-theme-settings'
import { BUILT_IN_APP_THEMES, type AppThemeSeed } from './built-in-app-themes'
import { contrastRatio, parseCssRgbColor, type RgbaColor } from './terminal-title-contrast'
type Rgb = Pick<RgbaColor, 'r' | 'g' | 'b'>
const BLACK: Rgb = { r: 0, g: 0, b: 0 }
const WHITE: Rgb = { r: 255, g: 255, b: 255 }
const AA_TEXT = 4.5

// Only static sRGB literals may become CSS. No canvas/system colors or compound values.
function readColor(value: string | undefined): Rgb | null {
  return value && /^#?(?:[a-f\d]{3}|[a-f\d]{6})$/i.test(value)
    ? parseCssRgbColor(value.startsWith('#') ? value : `#${value}`)
    : null
}

function mix(base: Rgb, tint: Rgb, amount: number): Rgb {
  return {
    r: Math.round(base.r + (tint.r - base.r) * amount),
    g: Math.round(base.g + (tint.g - base.g) * amount),
    b: Math.round(base.b + (tint.b - base.b) * amount)
  }
}

function prefersDarkInk(color: Rgb): boolean {
  return contrastRatio(BLACK, color) >= contrastRatio(WHITE, color)
}

function asHex({ r, g, b }: Rgb): string {
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`
}

function clears(color: Rgb, surfaces: readonly Rgb[], minimum: number): boolean {
  return surfaces.every((surface) => contrastRatio(color, surface) >= minimum)
}

function fit(color: Rgb, ink: Rgb, surfaces: readonly Rgb[], minimum = AA_TEXT): Rgb {
  if (clears(color, surfaces, minimum)) {
    return color
  }
  for (let step = 1; step < 20; step++) {
    const candidate = mix(color, ink, step / 20)
    if (clears(candidate, surfaces, minimum)) {
      return candidate
    }
  }
  return ink
}

export type AppThemePalette = {
  mode: AppColorMode
  background: string
  rail: string
  card: string
  popover: string
  raised: string
  hover: string
  foreground: string
  mutedForeground: string
  primary: string
  primaryForeground: string
  ring: string
  link: string
  border: string
  input: string
}

function buildPalette(seed: AppThemeSeed, background: Rgb, mode: AppColorMode): AppThemePalette {
  const ink = prefersDarkInk(background) ? BLACK : WHITE
  const opposite = ink === BLACK ? WHITE : BLACK
  const rawText = readColor(seed.foreground) ?? ink
  const surface = (value: string | undefined, tint: number): Rgb => {
    const color = readColor(value) ?? mix(background, rawText, tint)
    // Near the crossover even a small tint can make the same text unreadable on one surface.
    return contrastRatio(ink, color) >= AA_TEXT ? color : mix(background, opposite, tint)
  }
  const rail = surface(seed.rail, 0.03)
  const card = surface(seed.card, 0)
  const popover = surface(seed.popover, 0.05)
  const raised = surface(seed.raised, 0.07)
  const hover = surface(seed.hover, 0.12)
  const surfaces = [background, rail, card, popover, raised, hover]
  const text = fit(rawText, ink, surfaces)
  const mutedText = fit(
    readColor(seed.mutedForeground) ?? mix(background, text, 0.72),
    ink,
    surfaces
  )
  const primary = readColor(seed.primary) ?? text
  const preferredPrimaryText = readColor(seed.primaryForeground)
  const primaryText =
    preferredPrimaryText && contrastRatio(preferredPrimaryText, primary) >= AA_TEXT
      ? preferredPrimaryText
      : prefersDarkInk(primary)
        ? BLACK
        : WHITE
  const ring = fit(readColor(seed.ring) ?? primary, ink, surfaces, 3)
  return {
    mode,
    background: asHex(background),
    rail: asHex(rail),
    card: asHex(card),
    popover: asHex(popover),
    raised: asHex(raised),
    hover: asHex(hover),
    foreground: asHex(text),
    mutedForeground: asHex(mutedText),
    primary: asHex(primary),
    primaryForeground: asHex(primaryText),
    ring: asHex(ring),
    link: asHex(fit(readColor(seed.ring) ?? primary, ink, surfaces)),
    border: asHex(readColor(seed.border) ?? mix(background, text, 0.14)),
    input: asHex(readColor(seed.input ?? seed.border) ?? mix(background, text, 0.24))
  }
}

const builtInPalettes = new Map<string, AppThemePalette>()

export function builtInAppThemePalette(id: string, mode: AppColorMode): AppThemePalette | null {
  const cached = builtInPalettes.get(id)
  if (cached) {
    return cached.mode === mode ? cached : null
  }
  const builtIn = BUILT_IN_APP_THEMES.find(
    (candidate) => candidate.id === id && candidate.mode === mode
  )
  const background = readColor(builtIn?.seed.background)
  if (!builtIn || !background) {
    return null
  }
  const palette = buildPalette(builtIn.seed, background, mode)
  builtInPalettes.set(id, palette)
  return palette
}

export function terminalAppThemePalette(
  background: string | undefined,
  foreground: string | undefined,
  blue: string | undefined
): AppThemePalette | null {
  const terminal = readColor(background)
  if (!terminal || !background || !foreground) {
    return null
  }
  return buildPalette(
    { background, foreground, rail: background, primary: blue ?? foreground },
    terminal,
    prefersDarkInk(terminal) ? 'light' : 'dark'
  )
}
