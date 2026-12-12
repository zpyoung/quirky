import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PromptCacheCountdown } from './PromptCacheCountdown'

const clock = vi.hoisted(() => ({ now: 0 }))

vi.mock('react-native', () => ({ Text: 'Text' }))
vi.mock('../hooks/use-now', () => ({ useSharedNow: () => clock.now }))

describe('PromptCacheCountdown', () => {
  let renderer: ReactTestRenderer | null = null

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  function shown(expiresAt: number, now: number): string | null {
    clock.now = now
    act(() => {
      renderer = create(<PromptCacheCountdown expiresAt={expiresAt} style={undefined} />)
    })
    const drawn = renderer?.root.findAll(
      (node) => typeof node.props.accessibilityLabel === 'string'
    )[0]
    return drawn ? drawn.children.join('') : null
  }

  it('counts whole seconds down from the host deadline', () => {
    expect(shown(300_000 + 1_000, 1_000)).toBe('Cache 5:00')
    act(() => renderer?.unmount())
    expect(shown(61_500, 1_000)).toBe('Cache 1:01')
    act(() => renderer?.unmount())
    expect(shown(1_001_000, 1_000_000)).toBe('Cache 0:01')
  })

  it('renders nothing at or after the deadline', () => {
    expect(shown(5_000, 5_000)).toBeNull()
    act(() => renderer?.unmount())
    expect(shown(5_000, 9_000)).toBeNull()
  })
})
