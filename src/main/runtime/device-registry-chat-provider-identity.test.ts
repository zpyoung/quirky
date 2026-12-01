import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY } from '../../shared/agent-session-runtime-capabilities'
import { DeviceRegistry, type DeviceEntry } from './device-registry'
import { recordChatProviderIdentity } from './device-registry-chat-provider-identity'
import { DEVICE_REGISTRY_FILENAME } from './mobile-pairing-files'

function phoneRow(overrides: Partial<DeviceEntry> = {}): DeviceEntry {
  return {
    deviceId: 'phone-1',
    name: 'Phone',
    token: 'phone-token',
    scope: 'mobile',
    pairedAt: 1,
    lastSeenAt: 2,
    ...overrides
  }
}

function registryWith(rows: DeviceEntry[]): { registry: DeviceRegistry; path: string } {
  const userDataPath = mkdtempSync(join(tmpdir(), 'quirky-chat-identity-device-'))
  const path = join(userDataPath, DEVICE_REGISTRY_FILENAME)
  writeFileSync(path, JSON.stringify(rows))
  return { registry: new DeviceRegistry(userDataPath), path }
}

describe('device chat identity flag', () => {
  it('is set and persisted when a connection declares the capability, and cleared when a later one does not', () => {
    const { registry, path } = registryWith([phoneRow()])

    recordChatProviderIdentity(registry, 'phone-1', [CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY])
    expect(registry.getDevice('phone-1')?.chatProviderIdentity).toBe(true)
    expect(JSON.parse(readFileSync(path, 'utf8'))[0].chatProviderIdentity).toBe(true)

    recordChatProviderIdentity(registry, 'phone-1', [])
    expect(registry.getDevice('phone-1')).not.toHaveProperty('chatProviderIdentity')
    expect(JSON.parse(readFileSync(path, 'utf8'))[0]).not.toHaveProperty('chatProviderIdentity')
  })

  it('leaves a row written before the field existed without it', () => {
    const { registry } = registryWith([phoneRow()])

    expect(registry.getDevice('phone-1')?.chatProviderIdentity).toBeUndefined()
  })

  it('survives a reload and drops a value that is not true', () => {
    const { registry } = registryWith([
      phoneRow({ chatProviderIdentity: true }),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a hand-edited registry can hold any value here.
      phoneRow({ deviceId: 'phone-2', token: 'other-token', chatProviderIdentity: 'yes' as never })
    ])

    expect(registry.getDevice('phone-1')?.chatProviderIdentity).toBe(true)
    expect(registry.getDevice('phone-2')?.chatProviderIdentity).toBeUndefined()
  })

  it('ignores a device the registry does not know', () => {
    const { registry } = registryWith([])

    expect(() =>
      recordChatProviderIdentity(registry, 'missing', [CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY])
    ).not.toThrow()
  })
})
