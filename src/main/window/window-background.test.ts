import { describe, expect, it } from 'vitest'
import { getDefaultSettings } from '../../shared/constants'
import { WINDOW_BACKGROUND, resolveWindowBackground } from './window-background'

describe('resolveWindowBackground', () => {
  it('pins the graphite rail colours', () => {
    expect(WINDOW_BACKGROUND).toEqual({ dark: '#0c0d0f', light: '#eef0f3' })
  })

  it.each([true, false])('returns dark for the dark preference (dark OS=%s)', (prefersDark) => {
    expect(
      resolveWindowBackground({ ...getDefaultSettings('/tmp'), theme: 'dark' }, prefersDark)
    ).toBe('#0c0d0f')
  })

  it.each([true, false])('returns light for the light preference (dark OS=%s)', (prefersDark) => {
    expect(
      resolveWindowBackground({ ...getDefaultSettings('/tmp'), theme: 'light' }, prefersDark)
    ).toBe('#eef0f3')
  })

  it('follows the operating system for the system preference', () => {
    expect(resolveWindowBackground(undefined, true)).toBe('#0c0d0f')
    expect(resolveWindowBackground(undefined, false)).toBe('#eef0f3')
  })

  it('uses the matching app rail for a dark request that paints light', () => {
    expect(
      resolveWindowBackground(
        {
          ...getDefaultSettings('/tmp'),
          theme: 'dark',
          appThemeDark: 'match-terminal',
          terminalColorOverrides: { background: '#f1eee7', foreground: '#151515' }
        },
        true
      )
    ).toBe('#f1eee7')
  })
})
