import { describe, expect, it } from 'vitest'
import { managedQuirkydUpdateForce } from './quirkyd-runtime-maintenance'

describe('managedQuirkydUpdateForce', () => {
  it('keeps a bare force (CLI --force) from ending uncounted in-process terminals', () => {
    expect(managedQuirkydUpdateForce({ force: true })).toBe('live-terminals')
  })

  it('passes full force only with the confirmation (CLI --force --yes)', () => {
    expect(managedQuirkydUpdateForce({ force: true, endInProcessTerminals: true })).toBe(true)
  })

  it('ignores the confirmation without force', () => {
    expect(managedQuirkydUpdateForce({ force: false, endInProcessTerminals: true })).toBe(false)
    expect(managedQuirkydUpdateForce({ endInProcessTerminals: true })).toBeUndefined()
  })

  it('keeps Update anyway at the live-terminals level', () => {
    expect(
      managedQuirkydUpdateForce({ pastLiveTerminals: { incumbentVersion: 'v1' }, force: true })
    ).toBe('live-terminals')
  })
})
