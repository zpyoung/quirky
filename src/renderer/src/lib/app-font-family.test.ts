import { expect, it } from 'vitest'
import { buildAppFontFamily } from './app-font-family'

it('keeps the requested app font order and appends only missing fallbacks', () => {
  expect(buildAppFontFamily(`system-ui, "Noto Sans", 'segoe ui', -apple-system`)).toBe(
    'system-ui, "Noto Sans", "segoe ui", -apple-system, "Geist", BlinkMacSystemFont, sans-serif'
  )
})
