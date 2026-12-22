import { describe, expect, it } from 'vitest'
import { holdKeyOf, parseHoldKey, type ParsedHoldKey } from './avatar-hold-keys'

describe('plugin approval hold keys', () => {
  it('round-trips parts that contain the separator and percent signs', () => {
    const key: ParsedHoldKey = {
      kind: 'plugin-approval',
      hostId: 'runtime:env-1',
      pluginKey: 'lab.probe',
      projectKey: 'folder:/Users/me/100%',
      correlationId: 'run:7:step'
    }
    expect(parseHoldKey(holdKeyOf(key))).toEqual(key)
  })

  it.each([
    'plugin-approval:local:lab.probe:project%3Ap1',
    'plugin-approval:local:lab.probe::corr',
    'plugin-approval:local:lab.probe:%E0%A4%A:corr'
  ])('reads %s as no known key', (text) => {
    expect(parseHoldKey(text)).toBeNull()
  })
})
