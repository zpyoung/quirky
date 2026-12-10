import { expect, it } from 'vitest'
import { settingsRevealDelta } from './settings-list-scroll'

it('keeps the heading visible when the heading and details fit without the full inset', () => {
  expect(settingsRevealDelta(270, 20, 200, 100)).toBe(100)
})

it('gives the target its full inset when the heading and target cannot both fit', () => {
  expect(settingsRevealDelta(310, 20, 200, 100)).toBe(154)
})

it('shrinks both insets rather than clipping details that nearly fill the viewport', () => {
  expect(settingsRevealDelta(400, 290, 300)).toBe(395)
})

it('shows the top of a row taller than the viewport instead of scrolling past it', () => {
  expect(settingsRevealDelta(400, 500, 300)).toBe(376)
})
