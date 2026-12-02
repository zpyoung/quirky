import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { canonicalizeCapabilitySet, type PluginCapability } from './plugin-capabilities'
import { fingerprintPluginConsent } from './plugin-consent-fingerprint'
import {
  getPluginActivationState,
  needsReconsent,
  normalizePluginConsents
} from './plugin-consent-state'
import {
  parsePluginLockfile,
  serializePluginLockfile,
  type PluginLockfile
} from './plugin-install-lockfile'

const workspaceRead: PluginCapability = { kind: 'workspace:read' }
const storage: PluginCapability = { kind: 'storage' }

describe('fingerprintPluginConsent', () => {
  it('drops malformed persisted consent identities and oversized fingerprints', () => {
    expect(
      normalizePluginConsents({
        __proto__: 'polluted',
        constructor: 'polluted',
        invalid: 'sha256-invalid',
        'quirky-samples.demo': 'sha256-valid',
        'quirky-samples.large': 'x'.repeat(257)
      })
    ).toEqual({ 'quirky-samples.demo': 'sha256-valid' })
  })

  it('is stable across capability order and duplicate declarations', () => {
    const first = fingerprintPluginConsent({
      main: undefined,
      capabilities: [workspaceRead, storage, workspaceRead]
    })
    const second = fingerprintPluginConsent({
      main: undefined,
      capabilities: [storage, workspaceRead]
    })

    expect(first).toBe(second)
  })

  it('changes when a panel-only plugin gains a trusted Node worker', () => {
    const panelOnly = fingerprintPluginConsent({ main: undefined, capabilities: [] })
    const withWorker = fingerprintPluginConsent({ main: 'worker.js', capabilities: [] })

    expect(withWorker).not.toBe(panelOnly)
    const lists = {
      pluginConsents: { 'quirky-samples.demo': panelOnly },
      disabledPlugins: []
    }
    expect(getPluginActivationState('quirky-samples.demo', withWorker, lists)).toBe('pending')
    expect(needsReconsent('quirky-samples.demo', withWorker, lists)).toBe(true)
  })

  it('preserves capability-only fingerprints for existing panel plugins', () => {
    const capabilities = [workspaceRead, storage]
    const legacy = `sha256-${createHash('sha256')
      .update(canonicalizeCapabilitySet(capabilities))
      .digest('base64')}`

    expect(fingerprintPluginConsent({ main: undefined, capabilities })).toBe(legacy)
  })

  it('requires re-consent when instructional content bytes change', () => {
    const subject = {
      main: undefined,
      capabilities: [],
      contributes: {
        keybindings: [],
        vmRecipes: [{ path: 'recipes/cloud.json' }],
        agents: []
      }
    }
    const first = fingerprintPluginConsent(subject, 'a'.repeat(64))
    const second = fingerprintPluginConsent(subject, 'b'.repeat(64))

    expect(second).not.toBe(first)
    expect(
      getPluginActivationState('quirky-samples.recipes', second, {
        pluginConsents: { 'quirky-samples.recipes': first },
        disabledPlugins: []
      })
    ).toBe('pending')
  })

  it('does not invalidate inert content consent when only its content hash changes', () => {
    const subject = {
      main: undefined,
      capabilities: [],
      contributes: {
        keybindings: [],
        vmRecipes: [],
        agents: []
      }
    }

    expect(fingerprintPluginConsent(subject, 'a'.repeat(64))).toBe(
      fingerprintPluginConsent(subject, 'b'.repeat(64))
    )
  })
})

describe('plugin install lockfile consent fingerprints', () => {
  const persistedEntry = {
    pluginKey: 'quirky-samples.demo',
    version: '1.0.0',
    source: { kind: 'local-path' as const, path: '/plugins/demo' },
    resolvedCommit: null,
    contentHash: '0123456789abcdef0123456789abcdef',
    capabilityHash: 'sha256-legacy-name',
    installedAt: 1
  }

  it('reads the legacy capabilityHash field as a consent fingerprint', () => {
    const parsed = parsePluginLockfile({
      version: 1,
      plugins: { 'quirky-samples.demo': persistedEntry }
    })

    expect(parsed.plugins['quirky-samples.demo']?.consentFingerprint).toBe('sha256-legacy-name')
  })

  it('keeps writing the v1 field name for rollback compatibility', () => {
    const lock: PluginLockfile = {
      version: 1,
      plugins: {
        'quirky-samples.demo': {
          ...persistedEntry,
          consentFingerprint: 'sha256-current'
        }
      }
    }

    expect(serializePluginLockfile(lock)).toMatchObject({
      version: 1,
      plugins: {
        'quirky-samples.demo': {
          capabilityHash: 'sha256-current'
        }
      }
    })
    expect(
      (serializePluginLockfile(lock) as { plugins: Record<string, unknown> }).plugins[
        'quirky-samples.demo'
      ]
    ).not.toHaveProperty('consentFingerprint')
  })

  it('drops a lockfile whose record key disagrees with its embedded identity', () => {
    const parsed = parsePluginLockfile({
      version: 1,
      plugins: {
        'quirky-samples.other': persistedEntry
      }
    })

    expect(parsed.plugins).toEqual({})
  })

  it('accepts SHA-256 Git object ids in lockfile provenance', () => {
    const parsed = parsePluginLockfile({
      version: 1,
      plugins: {
        'quirky-samples.demo': { ...persistedEntry, resolvedCommit: 'a'.repeat(64) }
      }
    })

    expect(parsed.plugins['quirky-samples.demo']?.resolvedCommit).toBe('a'.repeat(64))
  })
})

describe('fingerprintPluginConsent services', () => {
  const hubService = { id: 'hub', command: 'node', args: ['server.js'], env: ['HUB_*'] }
  const withServices = (
    service: typeof hubService
  ): Parameters<typeof fingerprintPluginConsent>[0] => ({
    main: undefined,
    capabilities: [workspaceRead],
    contributes: { services: [service] }
  })

  it('leaves the fingerprint of a manifest without services unchanged', () => {
    const expected = `sha256-${createHash('sha256')
      .update(canonicalizeCapabilitySet([workspaceRead]))
      .digest('base64')}`

    expect(fingerprintPluginConsent({ main: undefined, capabilities: [workspaceRead] })).toBe(
      expected
    )
    expect(
      fingerprintPluginConsent({
        main: undefined,
        capabilities: [workspaceRead],
        contributes: { services: [] }
      })
    ).toBe(expected)
  })

  it('changes when a service is added or its id, command, args or env patterns change', () => {
    const base = fingerprintPluginConsent(withServices(hubService))

    expect(base).not.toBe(
      fingerprintPluginConsent({ main: undefined, capabilities: [workspaceRead] })
    )
    for (const changed of [
      { ...hubService, id: 'other' },
      { ...hubService, command: 'bun' },
      { ...hubService, args: ['other.js'] },
      { ...hubService, env: ['HUB_*', 'API_KEY'] }
    ]) {
      expect(fingerprintPluginConsent(withServices(changed))).not.toBe(base)
    }
  })

  it('ignores env pattern order', () => {
    expect(fingerprintPluginConsent(withServices({ ...hubService, env: ['A_KEY', 'B_KEY'] }))).toBe(
      fingerprintPluginConsent(withServices({ ...hubService, env: ['B_KEY', 'A_KEY'] }))
    )
  })
})
