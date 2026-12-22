import { describe, expect, it } from 'vitest'
import { fingerprintPluginConsent } from '../../shared/plugins/plugin-consent-fingerprint'
import { getPluginActivationState, needsReconsent } from '../../shared/plugins/plugin-consent-state'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { authorizeSource } from './plugin-source-identity'

const KEY = 'lab.pibolt'
const base = {
  manifestVersion: 1,
  pluginApi: 2,
  id: 'pibolt',
  publisher: 'lab',
  name: 'Pi-Bolt',
  version: '1.0.0',
  engines: { quirky: '>=1.0.0' },
  requires: { agentHarness: 1, chatView: 1 },
  capabilities: [{ kind: 'agentHarness:run' }, { kind: 'chatView:appCode' }],
  contributes: {
    agentHarnesses: [
      {
        id: 'pi-bolt',
        title: 'Pi-Bolt',
        driver: 'pi-rpc',
        command: 'pi-bolt',
        args: [],
        version: { label: 'Pi-Bolt', supported: '>=1.5.0' }
      }
    ],
    chatViews: [{ id: 'board', title: 'Board', entry: 'view.mjs', defaultFor: [] }]
  }
}
const lists = { pluginConsents: {}, disabledPlugins: [] }

function state(extra: object, disabledPlugins: string[] = []) {
  const manifest = pluginManifestSchema.parse({ ...base, ...extra })
  const fingerprint = fingerprintPluginConsent(manifest, 'content')
  return getPluginActivationState(KEY, fingerprint, { ...lists, disabledPlugins })
}

describe('base consent for plugins whose parts are approved one by one', () => {
  it('asks for none unless the plugin is disabled', () => {
    expect(state({})).toBe('approved')
    expect(state({}, [KEY])).toBe('disabled')
    const manifest = pluginManifestSchema.parse(base)
    const before = { ...lists, pluginConsents: { [KEY]: 'sha256-old' } }
    expect(needsReconsent(KEY, fingerprintPluginConsent(manifest, 'content'), before)).toBe(false)
  })

  it('still asks when the plugin has anything else', () => {
    expect(state({ main: 'worker.mjs' })).toBe('pending')
    expect(
      state({
        capabilities: [...base.capabilities, { kind: 'storage' }],
        requires: { ...base.requires, storage: 1 }
      })
    ).toBe('pending')
    expect(
      state({
        contributes: {
          ...base.contributes,
          panels: [{ id: 'p', title: 'P', entry: 'p.html' }]
        }
      })
    ).toBe('pending')
  })

  it('needs no project grant for an agent or a view', () => {
    const manifest = pluginManifestSchema.parse(base)
    const plugin: ValidDiscoveredPlugin = {
      pluginKey: KEY,
      rootDir: '/plugin',
      manifest,
      consentFingerprint: '',
      contentHash: 'hash',
      isDev: false
    }
    const authorized = authorizeSource(plugin, 'origin', {})
    expect(authorized).not.toHaveProperty('error')
    expect(plugin.consentFingerprint).toContain('parts-only:')
  })
})
