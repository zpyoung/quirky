export type BrowserDomNavDirection = 'up' | 'down' | 'left' | 'right'

export function isBrowserDomNavDirection(value: unknown): value is BrowserDomNavDirection {
  return value === 'up' || value === 'down' || value === 'left' || value === 'right'
}

export function browserDomNavDirectionFromKey(key: string): BrowserDomNavDirection | undefined {
  switch (key) {
    case 'ArrowUp':
      return 'up'
    case 'ArrowDown':
      return 'down'
    case 'ArrowLeft':
      return 'left'
    case 'ArrowRight':
      return 'right'
    default:
      return undefined
  }
}
