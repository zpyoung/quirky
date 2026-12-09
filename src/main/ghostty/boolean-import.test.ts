import { expect, it } from 'vitest'
import { mapGhosttyToQuirky } from './mapper'
import { parseGhosttyConfig } from './parser'

it('reads the 1, t, T, 0, f and F boolean spellings Ghostty accepts', () => {
  const parsed = parseGhosttyConfig(
    'mouse-hide-while-typing = 1\ncursor-style-blink = f\nfocus-follows-mouse = T\n'
  )
  expect(mapGhosttyToQuirky(parsed)).toEqual({
    diff: {
      terminalMouseHideWhileTyping: true,
      terminalCursorBlink: false,
      terminalFocusFollowsMouse: true
    },
    unsupportedKeys: []
  })
})

it('reads a boolean spelling for background-blur-radius without a radius warning', () => {
  const parsed = parseGhosttyConfig('background-blur-radius = 1\n')
  expect(mapGhosttyToQuirky(parsed)).toEqual({
    diff: { windowBackgroundBlur: true },
    unsupportedKeys: []
  })
})

it('still reports a boolean spelling Ghostty rejects', () => {
  const parsed = parseGhosttyConfig('mouse-hide-while-typing = yes\n')
  expect(mapGhosttyToQuirky(parsed).unsupportedKeys).toEqual(['mouse-hide-while-typing'])
})

it('reads a bare boolean key as true and ignores a bare non-boolean key, as Ghostty does', () => {
  const parsed = parseGhosttyConfig(
    [
      'mouse-hide-while-typing',
      'focus-follows-mouse',
      'cursor-style-blink',
      'cursor-style-blink = false',
      'background-blur-radius',
      'font-family',
      'macos-option-as-alt'
    ].join('\n')
  )
  expect(mapGhosttyToQuirky(parsed, true)).toEqual({
    diff: {
      terminalMouseHideWhileTyping: true,
      terminalFocusFollowsMouse: true,
      terminalCursorBlink: false,
      windowBackgroundBlur: true
    },
    unsupportedKeys: []
  })
})
