import { describe, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { toolRequest } from '../../shared/plugins/plugin-tools'
import { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import { invokePluginCommand } from '../plugins/plugin-command-invocation'
import { listAvatarActions, runAvatarAction } from '../plugins/plugin-avatar-actions'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { REMOTE_HOST, SESSION_ID, createGateHarness, userTurn } from './avatar-gate.test-fixture'

const GENERATION = '84966870-f316-4cc3-8cc1-38dfb17c8246'
const PROJECTS = ['project:runewright', 'folder:pando']

function world(selectedProject?: string) {
  const plugin = {
    pluginKey: 'lab.issues',
    generation: GENERATION,
    rootDir: '/issues',
    isDev: false,
    contentHash: null,
    consentFingerprint: '',
    projectScopes: [...PROJECTS],
    manifest: pluginManifestSchema.parse({
      manifestVersion: 1,
      pluginApi: 2,
      publisher: 'lab',
      id: 'issues',
      name: 'Issues',
      version: '1.0.0',
      engines: { quirky: '>=2.0.0' },
      main: 'worker.mjs',
      requires: { commands: 1, projects: 1, invocation: 1, tools: 1, avatarActions: 1 },
      capabilities: [{ kind: 'projects:read' }],
      contributes: {
        commands: [{ id: 'catalog', title: 'Tools' }],
        tools: 'catalog',
        avatarActions: ['list', 'show', 'comment']
      }
    })
  }
  const state = {
    enabled: true,
    readOnly: true,
    beforeRun: () => {},
    beforeEnsure: () => {}
  }
  const executed: { projectKey: string; name: string }[] = []
  const worker = {
    commands: ['catalog'],
    invokeCommand: async (_command: string, args: unknown) => {
      const request = toolRequest.parse(args)
      if (request.method === 'list') {
        return {
          skill: { name: 'issues', instructions: 'Read issues and comment on them.' },
          tools: ['list', 'show', 'comment'].map((name) => ({
            name,
            description: name,
            inputSchema: {
              type: 'object',
              properties: {},
              ...(state.readOnly && name !== 'comment' ? { 'x-quirky-read-only': true } : {})
            }
          }))
        }
      }
      executed.push({ projectKey: request.projectKey, name: request.name })
      return { ok: true, value: { project: request.projectKey, issue: 'ISS-1' } }
    },
    deliverEvent: vi.fn(),
    lastActivityAt: () => 0,
    inFlightCount: () => 0,
    dispose: async () => {},
    kill: vi.fn(),
    onExit: vi.fn()
  }
  const host: Parameters<typeof listAvatarActions>[0] = {
    options: { projectId: selectedProject },
    whenReady: async () => {},
    getDiscovered: () => [plugin],
    findValidPlugin: (key) => (key === plugin.pluginKey ? plugin : null),
    activationState: () => (state.enabled ? 'approved' : 'disabled'),
    invokeCommand: (key, command, args, caller) =>
      invokePluginCommand(
        {
          ensure: async () => {
            state.beforeEnsure()
            return worker
          }
        },
        () => (state.enabled ? plugin : null),
        key,
        command,
        args,
        caller
      )
  }
  const harness = createGateHarness(userTurn('What is stuck? Read the issues.'))
  const install = (hostId: string) => {
    harness.rpc.on(hostId, 'plugins.listActions', () => listAvatarActions(host, SESSION_ID))
    harness.rpc.on(hostId, 'plugins.runAction', (params) => {
      state.beforeRun()
      return runAvatarAction(host, SESSION_ID, PluginRunActionParams.parse(params))
    })
  }
  install(AVATAR_LOCAL_HOST_ID)
  const args = (projectKey = PROJECTS[0], name = 'list') => ({
    pluginKey: plugin.pluginKey,
    projectKey,
    generation: GENERATION,
    version: 1,
    name,
    input: {}
  })
  return { harness, host, state, plugin, executed, args, install }
}

describe('avatar plugin issue reads', () => {
  it.each(['project:unrelated', undefined])(
    'reads granted projects and folders without approval when selection is %s',
    async (selected) => {
      const { harness, executed, args } = world(selected)
      harness.floor.outcome = 'declined'
      for (const [project, name] of [
        [PROJECTS[0], 'list'],
        [PROJECTS[1], 'list'],
        [PROJECTS[0], 'show']
      ]) {
        await expect(
          harness.gate.invoke(SESSION_ID, { verb: 'plugins.runAction', args: args(project, name) })
        ).resolves.toMatchObject({ result: { ok: true, value: { project } } })
      }
      expect(executed).toEqual([
        { projectKey: PROJECTS[0], name: 'list' },
        { projectKey: PROJECTS[1], name: 'list' },
        { projectKey: PROJECTS[0], name: 'show' }
      ])
      expect(harness.floor.holds).toEqual([])
      expect(harness.stores.log.list({})).toEqual([])
    }
  )

  it('reports the same no-hold decision without executing a dry run', async () => {
    const { harness, executed, args } = world()
    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'avatar.check',
        args: { verb: 'plugins.runAction', args: args() }
      })
    ).resolves.toMatchObject({ result: { outcome: 'would-run' } })
    expect(executed).toEqual([])
    expect(harness.floor.holds).toEqual([])
    expect(harness.stores.log.list({})).toEqual([])
  })

  it.each([undefined, false, true])(
    'holds writes even with a caller readOnly hint of %s',
    async (hint) => {
      const { harness, executed, args } = world()
      harness.floor.outcome = 'declined'
      await expect(
        harness.gate.invoke(SESSION_ID, {
          verb: 'plugins.runAction',
          args: { ...args(PROJECTS[0], 'comment'), readOnly: hint }
        })
      ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
      expect(harness.floor.holds).toHaveLength(1)
      expect(harness.floor.holds[0].actionDetails?.[0]).toBe('plugins.runAction')
      expect(executed).toEqual([])
    }
  )

  it('refuses a forged read-only requirement even after a write is approved', async () => {
    const { harness, executed, args } = world()
    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'plugins.runAction',
        args: { ...args(PROJECTS[0], 'comment'), readOnly: true }
      })
    ).rejects.toThrow('scope_denied')
    expect(harness.floor.holds).toHaveLength(1)
    expect(executed).toEqual([])
  })

  it.each(['project:unrelated', undefined])(
    'runs an approved write in a granted project when selection is %s',
    async (selected) => {
      const { harness, executed, args } = world(selected)
      await harness.gate.invoke(SESSION_ID, {
        verb: 'plugins.runAction',
        args: args(PROJECTS[1], 'comment')
      })
      expect(harness.floor.holds).toHaveLength(1)
      expect(executed).toEqual([{ projectKey: PROJECTS[1], name: 'comment' }])
    }
  )

  it.each(['effect', 'grant', 'generation', 'disabled', 'worker-start', 'worker-reload'])(
    'refuses a verified read if %s changes before dispatch',
    async (change) => {
      const { harness, state, plugin, executed, args } = world()
      state.beforeRun = () => {
        if (change === 'effect') {
          state.readOnly = false
        } else if (change === 'grant') {
          plugin.projectScopes = []
        } else if (change === 'generation') {
          plugin.generation = 'b4966870-f316-4cc3-8cc1-38dfb17c8246'
        } else if (change === 'disabled') {
          state.enabled = false
        } else {
          let activations = 0
          state.beforeEnsure = () => {
            activations += 1
            if (activations === 2) {
              if (change === 'worker-reload') {
                plugin.generation = 'b4966870-f316-4cc3-8cc1-38dfb17c8246'
              } else {
                plugin.projectScopes = []
              }
            }
          }
        }
      }
      await expect(
        harness.gate.invoke(SESSION_ID, { verb: 'plugins.runAction', args: args() })
      ).rejects.toThrow('scope_denied')
      expect(harness.floor.holds).toEqual([])
      expect(executed).toEqual([])
    }
  )

  it('does not borrow local metadata when a paired host has no compatible catalog', async () => {
    const { harness, executed, args } = world()
    harness.floor.outcome = 'declined'
    await expect(
      harness.gate.invoke(SESSION_ID, {
        host: REMOTE_HOST,
        verb: 'plugins.runAction',
        args: args()
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(executed).toEqual([])
    expect(harness.rpc.calls.filter((call) => call.method === 'plugins.listActions')).toEqual([
      { hostId: REMOTE_HOST, method: 'plugins.listActions', params: undefined }
    ])
  })

  it('keeps legacy catalogs on the approval path', async () => {
    const { harness, state, executed, args } = world()
    state.readOnly = false
    harness.floor.outcome = 'declined'
    await expect(
      harness.gate.invoke(SESSION_ID, { verb: 'plugins.runAction', args: args() })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(executed).toEqual([])
  })

  it.each([
    'missing',
    'malformed',
    'duplicate',
    'project',
    'generation',
    'plugin',
    'name',
    'version',
    'unavailable'
  ])('does not trust a caller hint when the catalog is %s', async (change) => {
    const { harness, host, executed, args } = world()
    const catalog = await listAvatarActions(host, SESSION_ID)
    const entry = catalog.find(
      (action) => action.projectKey === PROJECTS[0] && action.name === 'list'
    )
    if (!entry) {
      throw new Error('missing fixture action')
    }
    let listing: unknown = []
    if (change === 'malformed') {
      listing = [{ ...entry, readOnly: 'true' }]
    } else if (change === 'duplicate') {
      listing = [entry, entry]
    } else if (change === 'project') {
      listing = [{ ...entry, projectKey: PROJECTS[1] }]
    } else if (change === 'generation') {
      listing = [{ ...entry, generation: 'b4966870-f316-4cc3-8cc1-38dfb17c8246' }]
    } else if (change === 'plugin') {
      listing = [{ ...entry, pluginKey: 'lab.other' }]
    } else if (change === 'name') {
      listing = [{ ...entry, name: 'show' }]
    } else if (change === 'version') {
      listing = [{ ...entry, version: 2 }]
    }
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'plugins.listActions', () => {
      if (change === 'unavailable') {
        throw new Error('catalog unavailable')
      }
      return listing
    })
    harness.floor.outcome = 'declined'
    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'plugins.runAction',
        args: { ...args(), readOnly: true }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(executed).toEqual([])
    expect(harness.floor.holds).toHaveLength(1)
  })

  it('does not truncate later granted projects out of discovery', async () => {
    const { host, plugin } = world()
    plugin.projectScopes = Array.from({ length: 130 }, (_, i) => `project:p${i}`)
    const actions = await listAvatarActions(host, SESSION_ID)
    expect(actions).toHaveLength(390)
    expect(actions.at(-1)).toMatchObject({ projectKey: 'project:p129', name: 'comment' })
  })
})
