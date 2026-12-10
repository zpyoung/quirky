import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HostTerminalPolicy, hostTerminalPolicyPath } from './host-terminal-policy'

let home: string
let path: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'quirky-terminal-policy-'))
  const setting = hostTerminalPolicyPath(home, 'test-machine')
  if (!setting) {
    throw new Error('missing machine fixture')
  }
  path = setting
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
})

describe('running terminal policy', () => {
  it.each([
    [511, 256],
    [127, 64],
    [1, 1],
    [9000, 4096],
    [null, 256]
  ])('uses startup capacity %s to choose a default of %s', async (system, maximum) => {
    const probe = vi.fn(async () => system)
    const policy = new HostTerminalPolicy(path, {}, probe)
    await policy.initialize()
    probe.mockResolvedValueOnce(511)
    await expect(policy.status('daemon', () => true)).resolves.toMatchObject({
      maxTerminals: maximum,
      systemPtyLimit: 511,
      source: 'default'
    })
  })

  it('keeps policy on its physical host and gives the environment override precedence', async () => {
    const policy = new HostTerminalPolicy(path, {}, async () => 127)
    const other = new HostTerminalPolicy(
      hostTerminalPolicyPath(home, 'other-machine'),
      {},
      async () => 127
    )
    const override = new HostTerminalPolicy(
      path,
      { QUIRKY_DAEMON_MAX_HOST_TERMINALS: '12' },
      async () => 127
    )
    await Promise.all([policy.initialize(), other.initialize(), override.initialize()])
    await policy.save(20, 'a', () => true)
    const restarted = new HostTerminalPolicy(path, {}, async () => 127)
    await restarted.initialize()
    expect(restarted.admissionMaximum()).toBe(20)
    expect(other.admissionMaximum()).toBe(64)
    await expect(override.save(25, 'a', () => true)).rejects.toThrow('unavailable')
    await expect(override.status('a', () => true)).resolves.toMatchObject({
      maxTerminals: 12,
      source: 'environment',
      editable: false
    })
    expect(restarted.admissionMaximum()).toBe(20)
  })

  it('holds the last good cap when the saved file is unreadable and accepts a repair', async () => {
    const reader = new HostTerminalPolicy(path, {}, async () => 127)
    const writer = new HostTerminalPolicy(path, {}, async () => 127)
    await writer.save(22, 'a', () => true)
    expect(reader.admissionMaximum()).toBe(22)
    writeFileSync(path, '{broken', { mode: 0o600 })
    await expect(reader.status('b', () => true)).resolves.toMatchObject({
      maxTerminals: 22,
      savedUnreadable: true
    })
    expect(reader.admissionMaximum()).toBe(22)
    await writer.save(21, 'a', () => true)
    await expect(reader.status('b', () => true)).resolves.toMatchObject({
      maxTerminals: 21,
      savedUnreadable: false
    })
  })

  it('checks fresh capacity on save and never publishes for a replaced or timed-out daemon', async () => {
    const probe = vi.fn(async () => 127)
    const policy = new HostTerminalPolicy(path, {}, probe)
    await policy.save(22, 'a', () => true)
    probe.mockResolvedValueOnce(31)
    await expect(policy.save(32, 'a', () => true)).rejects.toThrow('exceeds host capacity')

    const capacity = Promise.withResolvers<number>()
    probe.mockReturnValueOnce(capacity.promise)
    let current = true
    const stale = policy.save(24, 'a', () => current)
    current = false
    capacity.resolve(127)
    await expect(stale).rejects.toThrow('Terminal host changed')

    vi.useFakeTimers()
    try {
      const slowCapacity = Promise.withResolvers<number>()
      probe.mockReturnValueOnce(slowCapacity.promise)
      const saving = policy.save(25, 'a', () => true)
      const refused = expect(saving).rejects.toThrow('Terminal host changed')
      await vi.advanceTimersByTimeAsync(2_000)
      await refused
      slowCapacity.resolve(127)
      await vi.advanceTimersByTimeAsync(1)
      expect(policy.admissionMaximum()).toBe(22)
    } finally {
      vi.useRealTimers()
    }
  })
})
