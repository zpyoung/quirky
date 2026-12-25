import { describe, expect, it } from 'vitest'
import { PI_BOLT_CHECK_IDS } from '../../../src/shared/pi-bolt-harness-compatibility.ts'
import { isolationProblems } from './run-hook-isolation.mjs'

const lost = { status: 'unsupported', reason: 'gone' }
const checksWithout = (...ids) =>
  PI_BOLT_CHECK_IDS.map((id) => ({ id, ...(ids.includes(id) ? lost : { status: 'works' }) }))

const problems = (faulty) =>
  isolationProblems({
    hook: 'tool_result',
    status: 'unsupported',
    ordinary: checksWithout(),
    faulty
  })

describe('losing one hook', () => {
  it('is contained when exactly the modules that use it are lost', () => {
    expect(problems(checksWithout('parallel-edits', 'trim-output'))).toEqual([])
  })

  it('is reported when it reaches another module', () => {
    expect(problems(checksWithout('parallel-edits', 'trim-output', 'blocked-calls'))).toEqual([
      'tool-guard is lost but does not need it'
    ])
  })

  it('is reported when a module that uses it stays on', () => {
    expect(problems(checksWithout('trim-output'))).toEqual(['edit-undo needs it but is not lost'])
  })

  it('is reported when a check gives the wrong status', () => {
    const faulty = checksWithout('parallel-edits', 'trim-output').map((check) =>
      check.id === 'trim-output' ? { ...check, status: 'could-not-check' } : check
    )

    expect(problems(faulty)).toEqual([
      'trim-output is recorded as could-not-check instead of unsupported'
    ])
  })
})
