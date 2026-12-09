export const TERMINAL_BASE_FONT_POINTS = 13
export const MIN_TERMINAL_FONT_POINTS = 7
export const MAX_TERMINAL_FONT_POINTS = 26

export function snapTerminalTextScale(scale: number): number {
  const points = Math.round(scale * TERMINAL_BASE_FONT_POINTS)
  return (
    Math.min(MAX_TERMINAL_FONT_POINTS, Math.max(MIN_TERMINAL_FONT_POINTS, points)) /
    TERMINAL_BASE_FONT_POINTS
  )
}
