/** The registry's lifetime on a mount: one per session, and swept when either one ends. */
import { describe, expect, it } from 'vitest'
import { mountHook } from '../test-support/mounted-react'
import { MediaHandleRegistry } from './media-handle-registry'
import { useMediaHandleRegistry } from './use-media-handle-registry'

const STAGED = { uri: 'file:///cache/a.png', mime: 'image/png', byteLength: 12 }

function harness() {
  const discarded: string[] = []
  const initialSession: string = 'session-a'
  const hook = mountHook(
    (sessionId: string) =>
      useMediaHandleRegistry({ sessionId, discard: (uri) => discarded.push(uri) }),
    initialSession
  )
  return { hook, discarded }
}

describe('the registry a mounted page session holds', () => {
  it('hands the same registry back across renders of one session', () => {
    const { hook } = harness()
    hook.rerender('session-a')
    expect(hook.renders).toHaveLength(2)
    expect(new Set(hook.renders).size).toBe(1)
  })

  it('releases every staged file when the page unmounts', () => {
    const { hook, discarded } = harness()
    hook.current.mint([STAGED, { ...STAGED, uri: 'file:///cache/b.png' }])
    expect(discarded).toEqual([])
    hook.unmount()
    expect(discarded).toEqual(['file:///cache/a.png', 'file:///cache/b.png'])
  })

  // The document behind the old session is gone, so nothing will ever `release` what it staged.
  it('releases the old session s files when a new session takes the mount', () => {
    const { hook, discarded } = harness()
    const first = hook.current
    first.mint([STAGED])
    hook.rerender('session-b')
    expect(discarded).toEqual(['file:///cache/a.png'])
    expect(hook.current).not.toBe(first)
    expect(hook.current.liveCount()).toBe(0)
  })

  it('gives a mount with no session a registry too, so a caller never holds null', () => {
    const discarded: string[] = []
    const hook = mountHook(
      () => useMediaHandleRegistry({ sessionId: null, discard: (uri) => discarded.push(uri) }),
      undefined
    )
    expect(hook.current).toBeInstanceOf(MediaHandleRegistry)
    hook.unmount()
    expect(discarded).toEqual([])
  })
})
