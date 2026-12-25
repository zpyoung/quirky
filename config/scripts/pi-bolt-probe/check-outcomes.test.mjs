import { describe, expect, it } from 'vitest'
import { hookGap } from './check-outcomes.mjs'

const loaded = (documentedNames) => ({ type: 'loaded', documentedNames })
const ran = (name) => ({ type: 'hook', name })
const needed = ['tool_call', 'agent_before_settle']

describe('a hook that never ran', () => {
  it('is no gap when every needed hook ran, whatever the guide says', () => {
    expect(hookGap([loaded([]), ...needed.map(ran)], needed)).toBeNull()
  })

  it('is unsupported when the build does not document it', () => {
    expect(hookGap([loaded(['tool_call']), ran('tool_call')], needed)).toEqual({
      status: 'unsupported',
      reason: 'this build has no agent_before_settle hook'
    })
  })

  it('is a failure when the build documents it', () => {
    expect(hookGap([loaded(needed), ran('tool_call')], needed)).toMatchObject({
      status: 'does-not-work',
      expected: expect.stringContaining('agent_before_settle')
    })
  })

  it('cannot be judged without the guide', () => {
    expect(hookGap([loaded(null)], needed)).toMatchObject({ status: 'could-not-check' })
  })

  it('is a failure when the extension itself never loaded', () => {
    expect(hookGap([], needed)).toMatchObject({
      status: 'does-not-work',
      actual: 'it did not load'
    })
  })
})
