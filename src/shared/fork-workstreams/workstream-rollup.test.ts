import { describe, expect, it } from 'vitest'
import { rollupWorkstream } from './workstream-rollup'

describe('rollupWorkstream', () => {
  it('counts needs-you, working and done sessions and ignores idle', () => {
    expect(
      rollupWorkstream({
        memberSessions: [
          { sessionId: 'a', phase: 'needs-you' },
          { sessionId: 'b', phase: 'working' },
          { sessionId: 'c', phase: 'done' },
          { sessionId: 'd', phase: 'idle' }
        ],
        openEscalationSessionIds: new Set()
      })
    ).toEqual({ needsYou: 1, working: 1, done: 1 })
  })

  it('counts a working session with an open escalation once, as needs-you', () => {
    expect(
      rollupWorkstream({
        memberSessions: [{ sessionId: 'a', phase: 'working' }],
        openEscalationSessionIds: new Set(['a'])
      })
    ).toEqual({ needsYou: 1, working: 0, done: 0 })
  })

  it('returns zeros for no sessions', () => {
    expect(rollupWorkstream({ memberSessions: [], openEscalationSessionIds: new Set() })).toEqual({
      needsYou: 0,
      working: 0,
      done: 0
    })
  })
})
