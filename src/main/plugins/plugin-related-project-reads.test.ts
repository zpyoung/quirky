import { afterEach, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { scopedPanelCaller, scopedToolCaller } from './plugin-command-invocation'
import { authorizeSource } from './plugin-source-identity'

const notebook = {
  manifestVersion: 1,
  pluginApi: 2,
  publisher: 'lab',
  id: 'notebook',
  name: 'Notebook',
  version: '1.0.0',
  engines: { quirky: '>=2.0.0' },
  main: 'worker.mjs',
  requires: { commands: 1, projects: 1, invocation: 1, tools: 1 },
  capabilities: [{ kind: 'projects:read' }],
  contributes: {
    commands: [
      { id: 'catalog', title: 'Tools' },
      { id: 'inspect', title: 'Read progress' }
    ],
    tools: 'catalog'
  }
}
const plugin = {
  manifest: pluginManifestSchema.parse(notebook),
  pluginKey: 'lab.notebook',
  rootDir: '/notebook',
  isDev: false,
  contentHash: null,
  consentFingerprint: '',
  projectScopes: ['project:a', 'folder:b']
}
const request = { method: 'call', projectKey: 'folder:b', name: 'read', input: {} }
const device = { kind: 'paired-device', subject: 'phone' } as const

afterEach(() => vi.unstubAllEnvs())

it('separates consented related-project read grants from the selected write scope', () => {
  const related = {
    ...plugin,
    manifest: pluginManifestSchema.parse({
      ...notebook,
      capabilities: [...notebook.capabilities, { kind: 'panel:invoke' }],
      requires: {
        ...notebook.requires,
        avatarActions: 1,
        botActions: 1,
        'panels.project': 1,
        'projects.relatedReads': 1
      },
      contributes: {
        ...notebook.contributes,
        avatarActions: ['read'],
        botActions: ['read'],
        panelCommands: [{ id: 'inspect', access: 'project' }]
      }
    })
  }
  const fingerprint = (relatedReads: boolean) => {
    const manifest = pluginManifestSchema.parse({
      ...notebook,
      requires: { ...notebook.requires, ...(relatedReads ? { 'projects.relatedReads': 1 } : {}) }
    })
    const result = authorizeSource({ ...plugin, manifest, isDev: true }, '/notebook', {
      projectGrants: { [plugin.pluginKey]: plugin.projectScopes }
    })
    if ('error' in result) {
      throw new Error(result.error)
    }
    return result.consentFingerprint
  }
  expect(fingerprint(true)).not.toBe(fingerprint(false))
  expect(
    scopedToolCaller(plugin, 'catalog', request, { kind: 'local-cli', subject: 'local' })
  ).toEqual({ kind: 'local-cli', subject: 'local', projectKeys: ['folder:b'] })
  for (const caller of [
    { kind: 'local-cli', subject: 'local' },
    { kind: 'avatar', subject: 'avatar' }
  ] as const) {
    expect(scopedToolCaller(related, 'catalog', request, caller)).toMatchObject({
      projectKeys: ['folder:b'],
      readProjectKeys: ['project:a', 'folder:b']
    })
  }
  expect(scopedToolCaller(related, 'catalog', request, { kind: 'bot', subject: 'bot' })).toEqual({
    kind: 'bot',
    subject: 'bot',
    projectKeys: ['folder:b']
  })
  expect(
    scopedPanelCaller(
      related,
      'inspect',
      { projectKey: 'folder:b' },
      { kind: 'desktop', subject: 'owner' }
    )
  ).toMatchObject({ projectKeys: ['folder:b'], readProjectKeys: ['project:a', 'folder:b'] })
  vi.stubEnv(
    'QUIRKY_PLUGIN_DEVICE_SCOPES',
    JSON.stringify({ phone: { 'lab.notebook': ['folder:b', 'project:c'] } })
  )
  expect(scopedToolCaller(related, 'catalog', request, device)).toMatchObject({
    projectKeys: ['folder:b'],
    readProjectKeys: ['folder:b']
  })
  expect(scopedPanelCaller(related, 'inspect', { projectKey: 'folder:b' }, device)).toMatchObject({
    projectKeys: ['folder:b'],
    readProjectKeys: ['folder:b']
  })
})
