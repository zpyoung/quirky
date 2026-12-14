export type BrowserPageZoomDirection = 'in' | 'out' | 'reset'

export function isBrowserPageZoomDirection(value: unknown): value is BrowserPageZoomDirection {
  return value === 'in' || value === 'out' || value === 'reset'
}

export type BrowserPageZoomCommand = {
  browserPageId: string
  direction: BrowserPageZoomDirection
}

export const DEFAULT_BROWSER_PAGE_ZOOM_LEVEL = 0

// Why: Chrome's page zoom presets; Electron levels are log base 1.2 of the zoom factor.
const BROWSER_PAGE_ZOOM_PERCENTS = [
  25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500
] as const

const ZOOM_BASE = 1.2
const LOG_ZOOM_BASE = Math.log(ZOOM_BASE)

export const BROWSER_PAGE_ZOOM_LEVELS: readonly number[] = BROWSER_PAGE_ZOOM_PERCENTS.map(
  (percent) => Math.log(percent / 100) / LOG_ZOOM_BASE
)

/** The nearest preset; anything that is not a finite level counts as 100%. */
function nearestZoomLevelIndex(level: unknown): number {
  if (typeof level !== 'number' || !Number.isFinite(level)) {
    return BROWSER_PAGE_ZOOM_PERCENTS.indexOf(100)
  }
  let nearest = 0
  let bestDistance = Math.abs(BROWSER_PAGE_ZOOM_LEVELS[nearest] - level)
  for (let index = 1; index < BROWSER_PAGE_ZOOM_LEVELS.length; index++) {
    const distance = Math.abs(BROWSER_PAGE_ZOOM_LEVELS[index] - level)
    if (distance < bestDistance) {
      nearest = index
      bestDistance = distance
    }
  }
  return nearest
}

/** Snaps any level, including ones saved before the presets, to the nearest preset. */
export function normalizeBrowserPageZoomLevel(value: unknown): number {
  return BROWSER_PAGE_ZOOM_LEVELS[nearestZoomLevelIndex(value)]
}

/** Scale Chromium applies to the guest's CSS px at this zoom level, unsnapped: UI zoom can set any level. */
export function browserPageZoomLevelToFactor(level: number): number {
  return Number.isFinite(level) ? ZOOM_BASE ** level : 1
}

export function browserPageZoomLevelToPercent(level: number): number {
  return BROWSER_PAGE_ZOOM_PERCENTS[nearestZoomLevelIndex(level)]
}

export function nextBrowserPageZoomLevel(
  current: number,
  direction: BrowserPageZoomDirection,
  resetLevel: number = DEFAULT_BROWSER_PAGE_ZOOM_LEVEL
): number {
  if (direction === 'reset') {
    return normalizeBrowserPageZoomLevel(resetLevel)
  }
  const index = nearestZoomLevelIndex(current)
  const next = direction === 'in' ? index + 1 : index - 1
  return BROWSER_PAGE_ZOOM_LEVELS[Math.max(0, Math.min(BROWSER_PAGE_ZOOM_LEVELS.length - 1, next))]
}
