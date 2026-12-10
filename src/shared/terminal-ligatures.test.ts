import { expect, it } from 'vitest'
import { resolveTerminalLigaturesEnabled } from './terminal-ligatures'

it('uses the first named family for automatic ligatures, not its fallbacks', () => {
  expect(resolveTerminalLigaturesEnabled('auto', `, '', 'Fira Code', Menlo`)).toBe(true)
  expect(resolveTerminalLigaturesEnabled('auto', 'Menlo, "Fira Code"')).toBe(false)
})
