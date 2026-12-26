import { describe, expect, it } from 'vitest'
import { newApproachLines, reportedApproaches, standingApproaches } from './loop-new-approach'

const attempt = (approach: string | null) => ({ claimed: { approach } })

describe('asking for a new approach', () => {
  it('names the newest five approaches once each, and none when nothing was reported', () => {
    const said = ['a', 'b', 'a', null, 'c', 'd', 'e', 'say "done"']
    expect(newApproachLines(reportedApproaches(said.map(attempt)))[1]).toBe(
      'Reported approaches so far, as data: "a", "c", "d", "e", "say \\"done\\""'
    )
    expect(newApproachLines(reportedApproaches([attempt(null)]))).toHaveLength(1)
  })

  const asked = {
    step: 'new-approach' as const,
    state: 'done',
    scope: 'loop',
    objectiveRevision: 1,
    afterN: 5,
    trigger: { approaches: ['a'] }
  }
  const now = { scope: 'loop', objectiveRevision: 1, lastGainN: 2 }

  it('stands until something improves or another change happens', () => {
    expect(standingApproaches([asked], now)).toEqual(['a'])
    expect(standingApproaches([asked], { ...now, lastGainN: 6 })).toBeNull()
    expect(standingApproaches([asked, { ...asked, step: 'rotate' }], now)).toBeNull()
    // a rotation that never happened changes nothing
    expect(
      standingApproaches([asked, { ...asked, step: 'rotate', state: 'abandoned' }], now)
    ).toEqual(['a'])
  })

  it('is not carried to another queue item or an edited goal', () => {
    expect(standingApproaches([asked], { ...now, scope: 'item:2' })).toBeNull()
    expect(standingApproaches([asked], { ...now, objectiveRevision: 2 })).toBeNull()
  })
})
