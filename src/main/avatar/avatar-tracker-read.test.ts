import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Command, Context } from '@quirky/plugin-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { initialize } from '../../../plugins/issues/src/profile.mjs'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import { listAvatarActions } from '../plugins/plugin-avatar-actions'
import { invokePluginCommand } from '../plugins/plugin-command-invocation'
import type { PluginService } from '../plugins/plugin-service'
import { authorizeSource } from '../plugins/plugin-source-identity'
import { eraseRpcMethods, type RpcContext } from '../runtime/rpc/core'
import { PLUGIN_METHODS, setPluginServiceForRpc } from '../runtime/rpc/methods/plugins'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import {
  createGateHarness,
  inboxItem,
  inboxTurn,
  REMOTE_HOST,
  SESSION_ID,
  userTurn
} from './avatar-gate.test-fixture'
import { findAvatarVerbs } from './avatar-verb-search'

// computed specifiers keep the plugin's sources out of this project's file list; vitest still loads them
const ISSUES_WORKER = '../../../plugins/issues/src/worker'
const issuesPlugin: {
  prepare(registry: {
    command(id: string, handler: Command): void
    on(): void
    workflow(): void
  }): Promise<void> | void
} = (await import(/* @vite-ignore */ ISSUES_WORKER)).default
const ISSUES_FIXTURES = '../../../plugins/issues/src/issues-fixtures'
const {
  fixtureCatalog,
  fixtureProject
}: {
  fixtureCatalog(): { projects: unknown[] }
  fixtureProject(id: string, displayName: string, sourceRepoIds: string[]): { id: string }
} = await import(/* @vite-ignore */ ISSUES_FIXTURES)

const GENERATION = 'f473bd2b-5295-432b-a3c9-e7bfd9073267'
const PROJECT = 'project:p-quirky'
const FOLDER = 'folder:f-notes'
const cleanups: (() => void)[] = []

afterEach(() => {
  setPluginServiceForRpc(null)
  vi.unstubAllEnvs()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

async function setup(hostId: string, extraProjectCount = 0) {
  const extraProjects = Array.from({ length: extraProjectCount }, (_, index) =>
    fixtureProject(`extra-${index}`, `Extra project ${index}`, [])
  )
  const projectScopes = [...extraProjects.map(({ id }) => `project:${id}`), PROJECT, FOLDER]
  vi.stubEnv('QUIRKY_PLUGIN_PROJECT_ID', undefined)
  vi.stubEnv(
    'QUIRKY_PLUGIN_DEVICE_SCOPES',
    JSON.stringify({ phone: { 'quirky.issues': projectScopes } })
  )
  const directory = mkdtempSync(join(tmpdir(), 'avatar-issues-'))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  const db = new DatabaseSync(join(directory, 'records.db'))
  initialize(db)
  db.prepare('INSERT INTO setup VALUES(1,?)').run('{}')
  db.close()
  const manifest = pluginManifestSchema.parse({
    ...JSON.parse(
      readFileSync(new URL('../../../plugins/issues/quirky-plugin.json', import.meta.url), 'utf8')
    ),
    engines: { quirky: '>=2.0.0' }
  })
  const current = {
    pluginKey: 'quirky.issues',
    rootDir: '/issues',
    manifest,
    consentFingerprint: 'approved',
    contentHash: null,
    isDev: false,
    generation: GENERATION,
    projectScopes
  }
  let enabled = true
  const catalog = fixtureCatalog()
  catalog.projects.push(...extraProjects)
  const context = (invocation: Context['invocation']): Context => {
    // SAFETY: the registered create, configure, list and show commands use only these context ports.
    return {
      invocation,
      projects: {
        catalog: async () => ({
          ...catalog,
          approved: current.projectScopes,
          detached: []
        })
      },
      profile: { directory: async () => ({ path: directory, generation: GENERATION }) }
    } as unknown as Context
  }
  const commands = new Map<string, Command>()
  await issuesPlugin.prepare({
    command: (id, handler) => {
      commands.set(id, handler)
    },
    on: () => {},
    workflow: () => {}
  })
  const invoke = async (id: string, ctx: Context, input: unknown) => {
    const command = commands.get(id)
    if (!command) {
      throw new Error(`No registered Issues command ${id}`)
    }
    return command(ctx, input)
  }
  const owner = context({ kind: 'desktop', subject: 'owner', projectKeys: [PROJECT, FOLDER] })
  for (const projectKey of [PROJECT, FOLDER]) {
    await invoke('configure', owner, {
      projectKey,
      prefix: projectKey === PROJECT ? 'WRK2' : 'NOTE'
    })
    await invoke('create', owner, {
      target: { project: projectKey },
      kind: 'bug',
      title: projectKey === PROJECT ? 'Avatar cannot read my issue' : 'Folder issue context',
      description: `Full reproduction and acceptance criteria for ${projectKey}`
    })
  }
  const host: Parameters<typeof listAvatarActions>[0] = {
    options: { projectId: process.env.QUIRKY_PLUGIN_PROJECT_ID },
    whenReady: async () => {},
    getDiscovered: () => [current],
    findValidPlugin: (key) => (key === current.pluginKey ? current : null),
    activationState: () => (enabled ? 'approved' : 'disabled'),
    invokeCommand: (key, command, input, caller) =>
      invokePluginCommand(
        {
          ensure: async () => ({
            commands: manifest.contributes.commands.map(({ id }) => id),
            invokeCommand: (id, args, invocation) => invoke(id, context(invocation), args),
            deliverEvent: vi.fn(),
            lastActivityAt: () => 0,
            inFlightCount: () => 0,
            dispose: async () => {},
            kill: vi.fn(),
            onExit: vi.fn()
          })
        },
        () => (enabled ? current : null),
        key,
        command,
        input,
        caller
      )
  }
  const harness = createGateHarness(userTurn('Put an agent on WRK2-1 from the Issues panel'))
  cleanups.push(() => harness.stores.database.close())
  // SAFETY: these RPC handlers only use the action ports implemented by this host fixture.
  setPluginServiceForRpc(host as PluginService)
  // SAFETY: action handlers use only the transport caller and never access the runtime.
  const rpcContext = {
    caller:
      hostId === AVATAR_LOCAL_HOST_ID
        ? { kind: 'avatar', sessionId: SESSION_ID }
        : { kind: 'paired-device', deviceId: 'phone' }
  } as RpcContext
  for (const name of ['plugins.listActions', 'plugins.runAction']) {
    const method = eraseRpcMethods(PLUGIN_METHODS).find((entry) => entry.name === name)
    if (!method || 'stream' in method) {
      throw new Error(`No RPC method ${name}`)
    }
    harness.rpc.on(hostId, name, (params) =>
      method.handler(method.params ? method.params.parse(params) : params, rpcContext)
    )
  }
  const actions = z.array(PluginRunActionParams.omit({ input: true }).passthrough()).parse(
    (
      await harness.gate.invoke(SESSION_ID, {
        verb: 'plugins.listActions',
        args: {},
        host: hostId
      })
    ).result
  )
  const read = (projectKey: string) => {
    const action = actions.find((entry) => entry.projectKey === projectKey && entry.name === 'show')
    if (!action) {
      throw new Error(`No Issues show action for ${projectKey}`)
    }
    return {
      verb: 'tracker.read',
      host: hostId,
      args: {
        op: 'quirky-issue',
        pluginKey: action.pluginKey,
        projectKey: action.projectKey,
        generation: action.generation,
        id: projectKey === PROJECT ? 'WRK2-1' : 'NOTE-1'
      }
    }
  }
  return {
    harness,
    host,
    current,
    actions,
    read,
    disable: () => {
      enabled = false
    }
  }
}

describe('Quirky Issues tracker reads', () => {
  it('requires an explicit reviewed read declaration and renewed consent when it changes', async () => {
    const { current } = await setup(AVATAR_LOCAL_HOST_ID)
    const declaration = current.manifest
    for (const avatarReadActions of [['show', 'show'], ['undeclared'], ['show', 'update']]) {
      expect(
        pluginManifestSchema.safeParse({
          ...declaration,
          contributes: { ...declaration.contributes, avatarReadActions }
        }).success
      ).toBe(false)
    }
    const requires = { ...declaration.requires }
    delete requires.avatarReadActions
    expect(pluginManifestSchema.safeParse({ ...declaration, requires }).success).toBe(false)
    const fingerprint = (names: string[]) => {
      const manifest = pluginManifestSchema.parse({
        ...declaration,
        contributes: { ...declaration.contributes, avatarReadActions: names }
      })
      const result = authorizeSource({ ...current, manifest, isDev: true }, '/issues', {
        projectGrants: { [current.pluginKey]: [PROJECT, FOLDER] }
      })
      if ('error' in result) {
        throw new Error(result.error)
      }
      return result.consentFingerprint
    }
    expect(fingerprint(['show'])).not.toBe(fingerprint(['show', 'list']))
  })

  it.each([
    [AVATAR_LOCAL_HOST_ID, PROJECT],
    [AVATAR_LOCAL_HOST_ID, FOLDER],
    [REMOTE_HOST, PROJECT],
    [REMOTE_HOST, FOLDER]
  ])(
    'returns native issue lists and full issues on %s in %s without a pilot project or approval',
    async (host, projectKey) => {
      const { harness, actions, read } = await setup(host)
      expect(process.env.QUIRKY_PLUGIN_PROJECT_ID).toBeUndefined()
      expect(new Set(actions.map((action) => action.projectKey))).toEqual(
        new Set([PROJECT, FOLDER])
      )
      expect(findAvatarVerbs('read Quirky issue WRK2-1 from the Issues panel')[0]?.name).toBe(
        'tracker.read'
      )

      const list = actions.find(
        (action) => action.projectKey === projectKey && action.name === 'list'
      )
      if (!list) {
        throw new Error(`No Issues list action for ${projectKey}`)
      }
      expect(list.readOnly).toBe(true)
      expect(
        await harness.gate.invoke(SESSION_ID, {
          verb: 'plugins.runAction',
          host,
          args: {
            pluginKey: list.pluginKey,
            projectKey,
            generation: list.generation,
            version: list.version,
            name: list.name,
            readOnly: list.readOnly,
            input: {}
          }
        })
      ).toMatchObject({
        result: {
          ok: true,
          value: {
            issues: [
              {
                id: projectKey === PROJECT ? 'WRK2-1' : 'NOTE-1',
                description: `Full reproduction and acceptance criteria for ${projectKey}`
              }
            ]
          }
        }
      })
      const result = await harness.gate.invoke(SESSION_ID, read(projectKey))

      expect(result).toMatchObject({
        result: {
          ok: true,
          value: {
            issue: {
              id: projectKey === PROJECT ? 'WRK2-1' : 'NOTE-1',
              title:
                projectKey === PROJECT ? 'Avatar cannot read my issue' : 'Folder issue context',
              description: `Full reproduction and acceptance criteria for ${projectKey}`
            }
          }
        }
      })
      expect(harness.floor.holds).toEqual([])
      expect(harness.rpc.calls.map(({ hostId, method }) => [hostId, method])).toEqual([
        [host, 'plugins.listActions'],
        [host, 'plugins.runAction'],
        [host, 'plugins.runAction']
      ])
    }
  )

  it.each([
    [AVATAR_LOCAL_HOST_ID, PROJECT],
    [AVATAR_LOCAL_HOST_ID, FOLDER],
    [REMOTE_HOST, PROJECT],
    [REMOTE_HOST, FOLDER]
  ])(
    'reads declared issues on %s in %s without relying on the avatar read marker',
    async (host, projectKey) => {
      const { harness, actions } = await setup(host)
      harness.floor.outcome = 'declined'
      harness.session.turn = inboxTurn([])
      const item = harness.stores.inbox.save(inboxItem({ kind: 'ask', holdKey: 'ask:waiting' }))
      const id = projectKey === PROJECT ? 'WRK2-1' : 'NOTE-1'
      for (const readOnly of [undefined, false]) {
        for (const name of ['list', 'show']) {
          const action = actions.find(
            (entry) => entry.projectKey === projectKey && entry.name === name
          )
          if (!action) {
            throw new Error(`No Issues ${name} action for ${projectKey}`)
          }
          const call = {
            verb: 'plugins.runAction',
            host,
            args: {
              pluginKey: action.pluginKey,
              projectKey,
              generation: action.generation,
              version: action.version,
              name,
              ...(readOnly === undefined ? {} : { readOnly }),
              input: name === 'list' ? {} : { id }
            }
          }
          const beforeCheck = harness.rpc.calls.filter(
            ({ method }) => method === 'plugins.runAction'
          ).length
          expect(
            await harness.gate.invoke(SESSION_ID, { verb: 'avatar.check', args: call })
          ).toMatchObject({
            result: { outcome: 'would-run', reasons: [] }
          })
          expect(
            harness.rpc.calls.filter(({ method }) => method === 'plugins.runAction')
          ).toHaveLength(beforeCheck)
          const issue = {
            id,
            description: `Full reproduction and acceptance criteria for ${projectKey}`
          }
          expect(await harness.gate.invoke(SESSION_ID, call)).toMatchObject({
            result: { ok: true, value: name === 'list' ? { issues: [issue] } : { issue } }
          })
        }
      }
      expect(harness.floor.holds).toEqual([])
      expect(harness.releases).toEqual([])
      expect(harness.stores.inbox.get(item.id)?.state).toBe('held')
      expect(harness.stores.log.list({ limit: 20 }).some((row) => row.kind === 'action')).toBe(
        false
      )
    }
  )

  it.each([
    [AVATAR_LOCAL_HOST_ID, 26],
    [AVATAR_LOCAL_HOST_ID, 129],
    [REMOTE_HOST, 26]
  ])('keeps every granted issue readable on %s with %i other projects', async (hostId, count) => {
    const { harness, current, actions, read } = await setup(hostId, count)
    expect(
      actions.filter(({ name }) => name === 'show').map(({ projectKey }) => projectKey)
    ).toEqual(current.projectScopes)
    expect(
      actions.filter(({ name }) => name === 'list').map(({ projectKey }) => projectKey)
    ).toEqual(current.projectScopes)
    const readCount = 2 * (count + 2)
    const writes = actions.filter(({ readOnly }) => readOnly !== true)
    expect(actions).toHaveLength(readCount + writes.length)
    // a project's writes are listed whole or not at all, and only a whole one is marked
    for (const projectKey of current.projectScopes) {
      const entries = actions.filter((entry) => entry.projectKey === projectKey)
      const whole = entries.every(({ listedInFull }) => listedInFull === true)
      expect(whole || entries.every(({ listedInFull }) => listedInFull === undefined)).toBe(true)
      const names = writes
        .filter((entry) => entry.projectKey === projectKey)
        .map(({ name }) => name)
        .sort()
      expect(names).toEqual(whole && hostId !== REMOTE_HOST ? ['comment', 'create', 'update'] : [])
      if (hostId === REMOTE_HOST || count === 26) {
        expect(whole).toBe(true)
      }
    }
    for (const projectKey of [PROJECT, FOLDER]) {
      expect(await harness.gate.invoke(SESSION_ID, read(projectKey))).toMatchObject({
        result: {
          ok: true,
          value: {
            issue: {
              id: projectKey === PROJECT ? 'WRK2-1' : 'NOTE-1',
              title:
                projectKey === PROJECT ? 'Avatar cannot read my issue' : 'Folder issue context',
              description: `Full reproduction and acceptance criteria for ${projectKey}`
            }
          }
        }
      })
    }
    expect(harness.floor.holds).toEqual([])
  })

  it('restricts the read to native show and refuses unapproved or revoked project scopes', async () => {
    const { harness, current, read } = await setup(REMOTE_HOST)
    const call = read(PROJECT)
    for (const extra of [
      { name: 'update' },
      { readOnly: false },
      { input: { id: 'WRK2-1', title: 'Changed' } }
    ]) {
      await expect(
        harness.gate.invoke(SESSION_ID, { ...call, args: { ...call.args, ...extra } })
      ).rejects.toMatchObject({ code: 'invalid_args' })
    }
    await expect(
      harness.gate.invoke(SESSION_ID, {
        ...call,
        args: { ...call.args, projectKey: 'project:unapproved' }
      })
    ).rejects.toThrow('scope_denied')
    await expect(
      harness.gate.invoke(SESSION_ID, {
        ...call,
        args: { ...call.args, pluginKey: 'other.issues' }
      })
    ).rejects.toThrow('scope_denied')
    current.projectScopes = [FOLDER]
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toThrow('scope_denied')
    expect(harness.floor.holds).toEqual([])
    expect(harness.rpc.calls.every(({ method }) => method.startsWith('plugins.'))).toBe(true)
  })

  it('refuses paired reads after device grants are revoked and never admits paired writes', async () => {
    const { harness, read } = await setup(REMOTE_HOST)
    const call = read(PROJECT)
    await expect(
      harness.rpc.call(REMOTE_HOST, 'plugins.runAction', {
        pluginKey: 'quirky.issues',
        projectKey: PROJECT,
        generation: GENERATION,
        version: 1,
        name: 'update',
        input: { id: 'WRK2-1', title: 'Changed', ifRevision: 1 }
      })
    ).rejects.toThrow('scope_denied')
    vi.stubEnv('QUIRKY_PLUGIN_DEVICE_SCOPES', '{}')
    expect(
      await harness.gate.invoke(SESSION_ID, {
        verb: 'plugins.listActions',
        args: {},
        host: REMOTE_HOST
      })
    ).toMatchObject({ result: [] })
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toThrow('scope_denied')
    expect(harness.floor.holds).toEqual([])
  })

  it.each([AVATAR_LOCAL_HOST_ID, REMOTE_HOST])(
    'refuses undeclared reads and writes in read-only mode on %s',
    async (hostId) => {
      const { harness, current, read } = await setup(hostId)
      await expect(
        harness.rpc.call(hostId, 'plugins.runAction', {
          pluginKey: 'quirky.issues',
          projectKey: PROJECT,
          generation: GENERATION,
          version: 1,
          name: 'update',
          readOnly: true,
          input: { id: 'WRK2-1', title: 'Changed', ifRevision: 1 }
        })
      ).rejects.toThrow('scope_denied')
      current.manifest.contributes.avatarReadActions = undefined
      await expect(harness.gate.invoke(SESSION_ID, read(PROJECT))).rejects.toThrow('scope_denied')
      expect(harness.floor.holds).toEqual([])
    }
  )

  it('still requires approval for a normal plugin write', async () => {
    const { harness, actions } = await setup(AVATAR_LOCAL_HOST_ID)
    const update = actions.find((entry) => entry.projectKey === PROJECT && entry.name === 'update')
    if (!update) {
      throw new Error('No Issues update action')
    }
    harness.floor.outcome = 'declined'
    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'plugins.runAction',
        args: {
          pluginKey: update.pluginKey,
          projectKey: update.projectKey,
          generation: update.generation,
          version: update.version,
          name: update.name,
          input: { id: 'WRK2-1', title: 'Changed', ifRevision: 1 }
        }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(harness.floor.holds).toHaveLength(1)
    expect(harness.floor.holds[0]?.summary).toMatch(
      /^Edit issue WRK2-1 \(\w+\) in .+: “Avatar cannot read my issue”$/u
    )
    // the card reads the issue it names; the write itself must not run
    expect(
      harness.rpc.calls
        .filter(({ method }) => method === 'plugins.runAction')
        .map(({ params }) => PluginRunActionParams.parse(params).name)
    ).toEqual(['show'])
  })

  it('fails closed for a disabled plugin or stale listing and keeps missing issues native', async () => {
    const { harness, host, current, read, disable } = await setup(AVATAR_LOCAL_HOST_ID)
    const call = read(PROJECT)
    expect(
      await harness.gate.invoke(SESSION_ID, { ...call, args: { ...call.args, id: 'WRK2-999' } })
    ).toMatchObject({ result: { ok: false, code: 'not_found' } })
    expect(
      await harness.gate.invoke(SESSION_ID, {
        ...read(FOLDER),
        args: { ...read(FOLDER).args, id: 'WRK2-1' }
      })
    ).toMatchObject({ result: { ok: false, code: 'not_found' } })
    current.generation = 'ea178f48-f48f-437e-a808-ed75ce38fe19'
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toThrow(
      'stale_generation: No action ran. Call plugins.listActions again on this same host'
    )
    current.generation = GENERATION
    disable()
    expect(await listAvatarActions(host, SESSION_ID)).toEqual([])
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toThrow('scope_denied')
    expect(harness.floor.holds).toEqual([])
    expect(harness.rpc.calls.every(({ method }) => method.startsWith('plugins.'))).toBe(true)
  })
})
