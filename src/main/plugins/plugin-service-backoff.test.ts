import { describe, expect, it } from 'vitest'
import { PluginServiceBackoff, SERVICE_HEALTHY_RESET_MS } from './plugin-service-backoff'

describe('PluginServiceBackoff', () => {
  it('restarts after 1 s, 5 s and 30 s, then every 5 minutes', () => {
    const backoff = new PluginServiceBackoff()
    const delays = [0, 1, 2, 3, 4].map((tick) => backoff.recordFailure(tick))
    expect(delays).toEqual([1_000, 5_000, 30_000, 300_000, 300_000])
  })

  it('reports failed from the third consecutive failure', () => {
    const backoff = new PluginServiceBackoff()
    backoff.recordFailure(0)
    backoff.recordFailure(1)
    expect(backoff.failed).toBe(false)
    backoff.recordFailure(2)
    expect(backoff.failed).toBe(true)
    expect(backoff.consecutiveFailures).toBe(3)
  })

  it('resets the count after ten minutes healthy but not before', () => {
    const backoff = new PluginServiceBackoff()
    backoff.recordFailure(0)
    backoff.recordFailure(1)
    backoff.markHealthy(1_000)
    expect(backoff.resetIfHealthy(1_000 + SERVICE_HEALTHY_RESET_MS - 1)).toBe(false)
    expect(backoff.consecutiveFailures).toBe(2)
    expect(backoff.resetIfHealthy(1_000 + SERVICE_HEALTHY_RESET_MS)).toBe(true)
    expect(backoff.consecutiveFailures).toBe(0)
  })

  it('applies the reset before counting a failure that follows a long healthy run', () => {
    const backoff = new PluginServiceBackoff()
    backoff.recordFailure(0)
    backoff.recordFailure(1)
    backoff.markHealthy(10)
    expect(backoff.recordFailure(10 + SERVICE_HEALTHY_RESET_MS)).toBe(1_000)
    expect(backoff.consecutiveFailures).toBe(1)
  })

  it('does not reset when the service crashed before the healthy window ended', () => {
    const backoff = new PluginServiceBackoff()
    backoff.recordFailure(0)
    backoff.markHealthy(10)
    expect(backoff.recordFailure(10 + SERVICE_HEALTHY_RESET_MS - 1)).toBe(5_000)
  })

  it('does not carry a healthy timestamp into a restarted process', () => {
    const backoff = new PluginServiceBackoff()
    backoff.recordFailure(0)
    backoff.markHealthy(1_000)
    backoff.clearHealthy()
    backoff.markHealthy(SERVICE_HEALTHY_RESET_MS)
    expect(backoff.resetIfHealthy(SERVICE_HEALTHY_RESET_MS + 1)).toBe(false)
    expect(backoff.consecutiveFailures).toBe(1)
    expect(backoff.resetIfHealthy(SERVICE_HEALTHY_RESET_MS * 2)).toBe(true)
  })
})
