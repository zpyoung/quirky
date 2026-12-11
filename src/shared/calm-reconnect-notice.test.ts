import { describe, expect, it } from 'vitest'
import { advanceCalmReconnectNotice } from './calm-reconnect-notice'

describe('calm reconnect notice', () => {
  it('never reveals a recovery that finishes before five seconds', () => {
    const outage = advanceCalmReconnectNotice(null, 'recovering', 0)
    const recovered = advanceCalmReconnectNotice(outage, 'healthy', 4_999)
    expect(recovered?.shownAt).toBeNull()
    expect(advanceCalmReconnectNotice(recovered, 'healthy', 6_000)).toBeNull()
  })

  it('shows action immediately and carries the notice through a short flap', () => {
    const outage = advanceCalmReconnectNotice(null, 'action', 5_200)
    expect(outage?.shownAt).toBe(5_200)
    const recovered = advanceCalmReconnectNotice(outage, 'healthy', 5_500)
    const dropped = advanceCalmReconnectNotice(recovered, 'recovering', 6_000)
    expect(dropped).toMatchObject({ shownAt: 5_200, startedAt: 5_200, healthyAt: null })
  })

  it('holds from when it actually became visible and starts fresh after settling', () => {
    const outage = advanceCalmReconnectNotice(null, 'recovering', 0)
    const delayed = advanceCalmReconnectNotice(outage, 'recovering', 10_000)
    expect(delayed?.shownAt).toBe(10_000)
    const recovered = advanceCalmReconnectNotice(delayed, 'healthy', 10_200)
    expect(advanceCalmReconnectNotice(recovered, 'healthy', 11_999)?.shownAt).toBe(10_000)
    expect(advanceCalmReconnectNotice(recovered, 'healthy', 12_000)).toBeNull()
    const next = advanceCalmReconnectNotice(recovered, 'recovering', 12_001)
    expect(next).toMatchObject({ startedAt: 12_001, shownAt: null })
  })
})
