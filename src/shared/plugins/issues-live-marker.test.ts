// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { liveMarker } from '../../../plugins/issues/src/ui/live-marker.js'

describe('issue live marker', () => {
  it('directs a waiting owner to Needs you instead of reporting work', () => {
    const marker = liveMarker({ kind: 'agent', agent: 'codex', state: 'waiting' })
    expect(marker?.textContent).toBe('! codex needs you · Answer in Needs you')
    expect(marker?.textContent).not.toContain('working')
    expect(marker?.getAttribute('data-live')).toBe('waiting')
  })

  it.each([
    ['active', '● codex working'],
    ['idle', '○ codex idle'],
    ['unknown', '○ codex session'],
    [undefined, '○ codex session']
  ])('only calls an observed active session working (%s)', (state, text) => {
    expect(liveMarker({ kind: 'agent', agent: 'codex', state })?.textContent).toBe(text)
  })

  it('keeps the existing pull request marker', () => {
    expect(liveMarker({ kind: 'pr', number: 42, checks: 'pending' })?.textContent).toBe(
      '… PR #42 · checks running'
    )
    expect(liveMarker(null)).toBeNull()
  })
})
