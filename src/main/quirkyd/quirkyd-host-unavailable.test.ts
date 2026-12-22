import { describe, expect, it } from 'vitest'
import { classifyQuirkydHostUnavailable } from './quirkyd-host-unavailable'

describe('classifyQuirkydHostUnavailable', () => {
  it('keeps an ordinary launch failure retryable', () => {
    expect(classifyQuirkydHostUnavailable(new Error('spawn failed'))).toBeNull()
    expect(classifyQuirkydHostUnavailable({ code: 'quirkyd_candidate_launch_failed' })).toBeNull()
  })
})
