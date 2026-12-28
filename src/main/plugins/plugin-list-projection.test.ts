import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { emptyPluginLockfile } from '../../shared/plugins/plugin-install-lockfile'
import { fingerprintPluginConsent } from '../../shared/plugins/plugin-consent-fingerprint'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { pluginActivationState } from './plugin-activation-policy'
import type { InvalidDiscoveredPlugin, ValidDiscoveredPlugin } from './plugin-discovery'
import { buildPluginList } from './plugin-list-projection'
import type { PluginService } from './plugin-service'

const manifest = pluginManifestSchema.parse({
  manifestVersion: 1,
  id: 'demo',
  publisher: 'quirky-samples',
  name: 'Demo',
  version: '1.0.0',
  engines: { quirky: '>=1.0.0' },
  pluginApi: 1,
  contributes: { panels: [], commands: [], events: [] },
  capabilities: [{ kind: 'workspace:read' }]
})

function serviceWith(
  discovered: ValidDiscoveredPlugin,
  options: {
    activation?: ReturnType<PluginService['activationState']>
    pluginConsents?: Record<string, string>
    worker?: ReturnType<PluginService['workerState']>
    vmRecipes?: ReturnType<PluginService['contentPacks']['vmRecipes']['preview']>
    commands?: ReturnType<PluginService['contentPacks']['commands']['preview']>
    capturesSelections?: boolean
    environmentProjectGrants?: PluginService['options']['environmentProjectGrants']
    autoGrantFuture?: PluginService['options']['autoGrantFuture']
  } = {}
): PluginService {
  const pluginConsents = options.pluginConsents ?? {}
  return {
    options: {
      getPluginConsents: () => pluginConsents,
      getDisabledPlugins: () => [],
      ...(options.capturesSelections ? { captures: {} } : {}),
      ...(options.environmentProjectGrants
        ? { environmentProjectGrants: options.environmentProjectGrants }
        : {}),
      ...(options.autoGrantFuture ? { autoGrantFuture: options.autoGrantFuture } : {})
    },
    getDiscovered: () => [discovered],
    activationState: () =>
      options.activation ??
      pluginActivationState(true, discovered, { pluginConsents, disabledPlugins: [] }),
    workerState: () => options.worker ?? { state: 'inactive', restarts: 0 },
    activationError: () => null,
    contentPacks: {
      vmRecipes: { preview: () => options.vmRecipes ?? [] },
      commands: { preview: () => options.commands ?? [] }
    }
  } as unknown as PluginService
}

describe('buildPluginList consent identity', () => {
  it('projects the exact current fingerprint for an optimistic consent write', async () => {
    const plugin: ValidDiscoveredPlugin = {
      pluginKey: 'quirky-samples.demo',
      rootDir: join(tmpdir(), 'plugins', 'demo'),
      manifest,
      consentFingerprint: 'sha256-current',
      contentHash: null,
      isDev: true
    }

    expect((await buildPluginList(serviceWith(plugin), emptyPluginLockfile()))[0]).toMatchObject({
      pluginKey: plugin.pluginKey,
      consentFingerprint: 'sha256-current',
      status: 'pending'
    })
  })

  it('discloses new slot permissions for review and enables them once approved, the sidebar only on the desktop', async () => {
    const requires = {
      commands: 1,
      invocation: 1,
      projects: 1,
      'panels.project': 1,
      'panels.slots': 1,
      'ui.slots': 1
    }
    const slot = {
      id: 'notes.workspace',
      location: 'workspace',
      when: 'workspace',
      title: 'Notes',
      icon: 'list',
      panel: 'notes',
      command: 'notes.open'
    }
    const projectsRead = { id: 'panel.projects', access: 'projects' }
    const previous = pluginManifestSchema.parse({
      ...manifest,
      pluginApi: 2,
      main: 'worker.mjs',
      requires,
      capabilities: [{ kind: 'panel:invoke' }, { kind: 'projects:read' }],
      contributes: {
        panels: [{ id: 'notes', title: 'Notes', entry: 'notes.html', location: 'main' }],
        commands: [
          { id: slot.command, title: 'Open notes' },
          { id: 'panel.projects', title: 'List project resources', internal: true }
        ],
        panelCommands: [projectsRead],
        slots: [slot]
      }
    })
    const optedIn = pluginManifestSchema.parse({
      ...previous,
      requires: { ...requires, sidebar: 1, search: 1 },
      capabilities: [
        ...previous.capabilities,
        { kind: 'sidebar:contribute' },
        { kind: 'search:contribute' }
      ],
      contributes: {
        ...previous.contributes,
        commands: [
          ...previous.contributes.commands,
          { id: 'notes.search', title: 'Search notes', internal: true }
        ],
        panelCommands: [projectsRead, { id: 'notes.search', access: 'search' }],
        slots: [
          {
            ...slot,
            sidebar: { command: 'panel.projects' },
            search: { command: 'notes.search' }
          }
        ]
      }
    })
    const consentFingerprint = fingerprintPluginConsent(optedIn, 'same-content')
    const plugin: ValidDiscoveredPlugin = {
      pluginKey: 'quirky-samples.demo',
      rootDir: join(tmpdir(), 'plugins', 'demo'),
      manifest: optedIn,
      consentFingerprint,
      contentHash: null,
      generation: 'generation',
      isDev: true,
      projectScopes: ['folder:approved']
    }
    const lock = emptyPluginLockfile()
    const [pending] = await buildPluginList(
      serviceWith(plugin, {
        pluginConsents: { [plugin.pluginKey]: fingerprintPluginConsent(previous, 'same-content') }
      }),
      lock,
      true
    )
    expect(pending).toMatchObject({ status: 'pending', needsReconsent: true })
    expect(pending?.capabilities).toContainEqual(
      expect.objectContaining({ kind: 'sidebar:contribute' })
    )
    expect(pending?.slots).toEqual([slot])

    const approved = serviceWith(plugin, {
      pluginConsents: { [plugin.pluginKey]: consentFingerprint }
    })
    const [desktop] = await buildPluginList(approved, lock, true)
    expect(desktop).toMatchObject({
      status: 'idle',
      projectScopes: ['folder:approved'],
      slots: [
        {
          ...slot,
          sidebar: { command: 'panel.projects' },
          search: { command: 'notes.search' }
        }
      ]
    })
    const [paired] = await buildPluginList(approved, lock)
    expect(paired?.slots).toEqual([{ ...slot, search: { command: 'notes.search' } }])
    expect(paired).not.toHaveProperty('projectScopes')
  })

  it('projects autoGrantFuture only for local settings, never for fixed environment access', async () => {
    const plugin: ValidDiscoveredPlugin = {
      pluginKey: 'quirky-samples.demo',
      rootDir: join(tmpdir(), 'plugins', 'demo'),
      manifest,
      consentFingerprint: 'sha256-current',
      contentHash: null,
      isDev: true,
      projectScopes: ['folder:approved']
    }
    const lock = emptyPluginLockfile()
    const autoGrant = (pluginKey: string) => pluginKey === plugin.pluginKey

    const [local] = await buildPluginList(
      serviceWith(plugin, { autoGrantFuture: autoGrant }),
      lock,
      true
    )
    expect(local?.projectAccess).toEqual({ fixed: false, autoGrantFuture: true })

    const [withoutCallback] = await buildPluginList(serviceWith(plugin), lock, true)
    expect(withoutCallback?.projectAccess).toEqual({ fixed: false })

    const [fixed] = await buildPluginList(
      serviceWith(plugin, {
        autoGrantFuture: autoGrant,
        environmentProjectGrants: { [plugin.pluginKey]: ['folder:approved'] }
      }),
      lock,
      true
    )
    expect(fixed?.projectAccess).toEqual({ fixed: true, autoGrantFuture: false })

    const [paired] = await buildPluginList(
      serviceWith(plugin, { autoGrantFuture: autoGrant }),
      lock
    )
    expect(paired?.projectAccess).toBeUndefined()
  })

  it('offers a plugin that saves selections on the desktop that owns it, once it is approved', async () => {
    const reviewer = pluginManifestSchema.parse({
      ...manifest,
      pluginApi: 2,
      main: 'worker.mjs',
      requires: { captures: 1, commands: 1, invocation: 1, projects: 1, requests: 1 },
      capabilities: [
        { kind: 'captures:review' },
        { kind: 'projects:read' },
        { kind: 'requests:send' }
      ],
      contributes: {
        panels: [{ id: 'library', title: 'Library', entry: 'library.html', location: 'main' }],
        captureReview: { panel: 'library', title: 'Save to Library' },
        requests: [
          { pluginKey: 'quirky.issues', name: 'captures.resolve', version: 1 },
          { pluginKey: 'quirky.pipelines', name: 'runs.list', version: 1 }
        ]
      }
    })
    const consentFingerprint = fingerprintPluginConsent(reviewer, 'same-content')
    const plugin: ValidDiscoveredPlugin = {
      pluginKey: 'quirky-samples.demo',
      rootDir: join(tmpdir(), 'plugins', 'demo'),
      manifest: reviewer,
      consentFingerprint,
      contentHash: null,
      generation: 'generation',
      isDev: true,
      projectScopes: ['folder:approved']
    }
    const lock = emptyPluginLockfile()
    const approved = serviceWith(plugin, {
      pluginConsents: { [plugin.pluginKey]: consentFingerprint },
      capturesSelections: true
    })
    expect((await buildPluginList(approved, lock, true))[0]?.captureReview).toEqual({
      panel: 'library',
      title: 'Save to Library',
      recordsFrom: ['quirky.issues']
    })
    for (const [service, desktop] of [
      [approved, false],
      [serviceWith(plugin, { capturesSelections: true }), true],
      [serviceWith(plugin, { pluginConsents: { [plugin.pluginKey]: consentFingerprint } }), true]
    ] as const) {
      const [entry] = await buildPluginList(service, lock, desktop)
      expect(entry).toBeDefined()
      expect(entry?.captureReview).toBeUndefined()
    }
  })

  it('projects supervised backoff as restarting instead of running', async () => {
    const plugin: ValidDiscoveredPlugin = {
      pluginKey: 'quirky-samples.demo',
      rootDir: join(tmpdir(), 'plugins', 'demo'),
      manifest,
      consentFingerprint: 'sha256-current',
      contentHash: null,
      isDev: true
    }

    expect(
      (
        await buildPluginList(
          serviceWith(plugin, {
            activation: 'approved',
            worker: { state: 'restarting', restarts: 2 }
          }),
          emptyPluginLockfile()
        )
      )[0]
    ).toMatchObject({ status: 'restarting', restarts: 2 })
  })

  it('does not attribute a shadowing dev plugin to the installed source', async () => {
    const plugin: ValidDiscoveredPlugin = {
      pluginKey: 'quirky-samples.demo',
      rootDir: join(tmpdir(), 'development', 'demo'),
      manifest,
      consentFingerprint: 'sha256-current',
      contentHash: null,
      isDev: true
    }
    const lock = {
      version: 1 as const,
      plugins: {
        [plugin.pluginKey]: {
          pluginKey: plugin.pluginKey,
          version: '1.0.0',
          source: { kind: 'git' as const, url: 'https://example.com/demo.git', ref: 'v1' },
          resolvedCommit: 'a'.repeat(40),
          contentHash: 'b'.repeat(64),
          consentFingerprint: 'sha256-installed',
          installedAt: 1
        }
      }
    }

    expect((await buildPluginList(serviceWith(plugin), lock))[0]).not.toHaveProperty('source')
  })

  it('does not expose an invalid development plugin absolute path as identity', async () => {
    const invalid: InvalidDiscoveredPlugin = {
      rootDir: join(tmpdir(), 'private', 'secret-plugin-path'),
      error: 'missing quirky-plugin.json',
      isDev: true
    }
    const service = {
      options: { getPluginConsents: () => ({}), getDisabledPlugins: () => [] },
      getDiscovered: () => [invalid]
    } as unknown as PluginService

    const projected = (await buildPluginList(service, emptyPluginLockfile()))[0]!
    expect(projected.pluginKey).toBe('invalid-development-plugin-1')
    expect(projected.name).toBe('invalid-development-plugin-1')
    expect(JSON.stringify(projected)).not.toContain(invalid.rootDir)
  })

  it('projects exact VM lifecycle commands for instructional consent', async () => {
    const recipeManifest = pluginManifestSchema.parse({
      ...manifest,
      contributes: { vmRecipes: [{ path: 'recipes/cloud.json' }] }
    })
    const plugin: ValidDiscoveredPlugin = {
      pluginKey: 'quirky-samples.demo',
      rootDir: join(tmpdir(), 'plugins', 'demo'),
      manifest: recipeManifest,
      consentFingerprint: 'sha256-current',
      consentContentHash: 'a'.repeat(64),
      contentHash: null,
      isDev: true
    }

    expect(
      (
        await buildPluginList(
          serviceWith(plugin, {
            vmRecipes: [
              {
                pluginKey: plugin.pluginKey,
                recipe: {
                  id: 'cloud',
                  name: 'Cloud',
                  create: './create.sh',
                  destroyDisabled: true
                }
              }
            ]
          }),
          emptyPluginLockfile()
        )
      )[0]?.vmRecipes
    ).toEqual([
      {
        id: 'cloud',
        name: 'Cloud',
        commands: [
          { phase: 'create', command: './create.sh' },
          { phase: 'destroy', command: 'none' }
        ]
      }
    ])
  })

  it('projects command handlers and normalized keybindings for consent and dispatch', async () => {
    const commandManifest = pluginManifestSchema.parse({
      ...manifest,
      contributes: {
        commands: [{ id: 'tasks', title: 'Open Tasks', context: 'worktree', action: 'view.tasks' }],
        keybindings: [{ command: 'tasks', key: 'mod+alt+t' }]
      }
    })
    const plugin: ValidDiscoveredPlugin = {
      pluginKey: 'quirky-samples.demo',
      rootDir: join(tmpdir(), 'plugins', 'demo'),
      manifest: commandManifest,
      consentFingerprint: 'sha256-current',
      consentContentHash: 'a'.repeat(64),
      contentHash: null,
      isDev: true
    }

    expect(
      (
        await buildPluginList(
          serviceWith(plugin, {
            commands: [
              {
                pluginKey: plugin.pluginKey,
                id: 'tasks',
                title: 'Open Tasks',
                context: 'worktree',
                handler: { type: 'built-in', action: 'view.tasks' },
                keybindings: [{ key: 'Mod+Alt+T', when: 'worktree' }]
              }
            ]
          }),
          emptyPluginLockfile()
        )
      )[0]?.commands
    ).toEqual([
      {
        id: 'tasks',
        title: 'Open Tasks',
        context: 'worktree',
        handler: { type: 'built-in', action: 'view.tasks' },
        keybindings: [{ key: 'Mod+Alt+T', when: 'worktree' }]
      }
    ])
  })
})
