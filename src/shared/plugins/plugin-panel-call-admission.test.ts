import { describe, expect, it } from 'vitest'
import { createPluginPanelCallAdmission } from './plugin-panel-call-admission'

describe('createPluginPanelCallAdmission', () => {
  it('shares the rate budget across panel sessions for one plugin', () => {
    let now = 0
    const admission = createPluginPanelCallAdmission({
      limits: { maxMessages: 2, perMs: 1_000 },
      now: () => now
    })

    expect(admission.admit('quirky-samples.one', { method: 'one' })).toBeNull()
    expect(admission.admit('quirky-samples.one', { method: 'two' })).toBeNull()
    expect(admission.admit('quirky-samples.one', { method: 'three' })).toEqual({
      code: 'rate_limited',
      retryAfterMs: 1_000
    })
    expect(admission.admit('quirky-samples.two', { method: 'one' })).toBeNull()

    now = 1_000
    expect(admission.admit('quirky-samples.one', { method: 'four' })).toBeNull()
  })

  it('rejects oversized calls and can revoke a plugin budget', () => {
    const admission = createPluginPanelCallAdmission({
      limits: { maxBytes: 32, maxMessages: 1, perMs: 10_000 },
      now: () => 0
    })

    expect(admission.admit('quirky-samples.one', { payload: 'x'.repeat(64) })).toBe('oversized')
    expect(admission.admit('quirky-samples.one', {})).toMatchObject({ code: 'rate_limited' })
    admission.clear('quirky-samples.one')
    expect(admission.admit('quirky-samples.one', {})).toBeNull()
  })

  it('routes own-plugin actions to the larger lane and unknown actions to the host lane', () => {
    const admission = createPluginPanelCallAdmission({
      limits: { maxBytes: 32, maxMessages: 1, perMs: 10_000 },
      ownPluginLimits: { maxMessages: 2, perMs: 10_000 },
      now: () => 0
    })
    const key = 'quirky-samples.one'
    const own = { action: 'commands.invoke', payload: 'x'.repeat(64) }

    expect(admission.admit(key, own)).toBeNull()
    expect(admission.admit(key, { action: 'panels.open' })).toBeNull()
    expect(admission.admit(key, own)).toMatchObject({ code: 'rate_limited' })
    expect(admission.admit(key, { action: 'not.a.method' })).toBeNull()
    expect(admission.admit(key, { action: 'not.a.method' })).toMatchObject({
      code: 'rate_limited',
      retryAfterMs: 10_000
    })
  })

  it('reports the time until the oldest counted message leaves the window', () => {
    let now = 0
    const admission = createPluginPanelCallAdmission({
      limits: { maxMessages: 2, perMs: 1_000 },
      now: () => now
    })
    admission.admit('quirky-samples.one', {})
    now = 400
    admission.admit('quirky-samples.one', {})
    now = 500

    expect(admission.admit('quirky-samples.one', {})).toEqual({
      code: 'rate_limited',
      retryAfterMs: 500
    })
  })
})
