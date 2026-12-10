export type PalettePosition = { x: number; y: number }

const PALETTE_POSITION_KEY = 'quirky.browser.annotate-palette-position'
export const DEFAULT_PALETTE_POSITION: PalettePosition = { x: 0.5, y: 1 }

export function clampPaletteFraction(value: number): number {
  return Math.min(1, Math.max(0, value))
}

export function readPalettePosition(): PalettePosition {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(PALETTE_POSITION_KEY) ?? 'null')
    if (typeof value === 'number' && Number.isFinite(value)) {
      return { x: clampPaletteFraction(value), y: 0 }
    }
    if (
      value &&
      typeof value === 'object' &&
      'x' in value &&
      typeof value.x === 'number' &&
      Number.isFinite(value.x) &&
      'y' in value &&
      typeof value.y === 'number' &&
      Number.isFinite(value.y)
    ) {
      return { x: clampPaletteFraction(value.x), y: clampPaletteFraction(value.y) }
    }
  } catch {
    // Storage can be restricted in a paired client.
  }
  return DEFAULT_PALETTE_POSITION
}

export function savePalettePosition(position: PalettePosition): void {
  try {
    localStorage.setItem(PALETTE_POSITION_KEY, JSON.stringify(position))
  } catch {
    // The palette remains movable for the current pane.
  }
}

export function movePalette(
  position: PalettePosition,
  deltaX: number,
  deltaY: number,
  travelX: number,
  travelY: number
): PalettePosition {
  return {
    x:
      deltaX !== 0 && travelX > 0
        ? clampPaletteFraction(position.x + deltaX / travelX)
        : position.x,
    y:
      deltaY !== 0 && travelY > 0 ? clampPaletteFraction(position.y + deltaY / travelY) : position.y
  }
}
