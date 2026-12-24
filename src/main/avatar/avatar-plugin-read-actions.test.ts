import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import { toolRequest } from '../../shared/plugins/plugin-tools'
import { listAvatarActions, runAvatarAction } from '../plugins/plugin-avatar-actions'
import { PluginGenerations } from '../plugins/plugin-generation'
import {
  REMOTE_HOST,
  SESSION_ID,
  createGateHarness,
  inboxItem,
  inboxTurn,
  userTurn
} from './avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'

const PROJECT = 'project:github:zpyoung/workday-pando'
const FOLDER = 'folder:notes'
const GENERATION = '620c6a19-a207-4a89-80a1-11bd90c38025'
const ISSUE = { ok: true, value: { issue: { id: 'WRK4-8', title: 'Show uncommitted work' } } }
const cleanups: (() => void)[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

function setup(hostId = AVATAR_LOCAL_HOST_ID, projectKey = PROJECT) {
  const harness = createGateHarness(userTurn('Work on WRK4-8 in Pando'))
  cleanups.push(() => harness.stores.database.close())
  vi.stubEnv(
    'QUIRKY_PLUGIN_DEVICE_SCOPES',
    JSON.stringify({ phone: { 'quirky.issues': [PROJECT, FOLDER] } })
  )
  const manifest = pluginManifestSchema.parse({
    ...JSON.parse(
      readFileSync(new URL('../../../plugins/issues/quirky-plugin.json', import.meta.url), 'utf8')
    ),
    engines: { quirky: '>=2.0.0' }
  })
  const plugin = {
    pluginKey: 'quirky.issues',
    rootDir: '/issues',
    manifest,
    consentFingerprint: 'approved',
    contentHash: null,
    isDev: false,
    generation: GENERATION,
    projectScopes: [PROJECT, FOLDER]
  }
  let enabled = true
  const invokeCommand = vi.fn(async (_key: string, _command: string, params: unknown) => {
    if (toolRequest.parse(params).method === 'list') {
      return {
        skill: { name: 'issues', instructions: 'Read and update project issues.' },
        tools: ['list', 'show', 'update'].map((name) => ({
          name,
          description: name,
          inputSchema: { type: 'object', properties: {} }
        }))
      }
    }
    return ISSUE
  })
  const host: Parameters<typeof runAvatarAction>[0] = {
    options: { projectId: undefined },
    whenReady: async () => {},
    getDiscovered: () => [plugin],
    findValidPlugin: (key) => (key === plugin.pluginKey ? plugin : null),
    activationState: () => (enabled ? 'approved' : 'disabled'),
    invokeCommand
  }
  const reader =
    hostId === AVATAR_LOCAL_HOST_ID
      ? undefined
      : { kind: 'paired-device' as const, subject: 'phone' }
  const actions = () => listAvatarActions(host, SESSION_ID, reader)
  harness.rpc.on(hostId, 'plugins.listActions', actions)
  harness.rpc.on(hostId, 'plugins.runAction', (params) =>
    runAvatarAction(host, SESSION_ID, PluginRunActionParams.parse(params), reader)
  )
  const call = {
    verb: 'plugins.runAction',
    host: hostId,
    args: {
      pluginKey: plugin.pluginKey,
      generation: GENERATION,
      projectKey,
      version: 1,
      name: 'show',
      readOnly: true,
      input: { id: 'WRK4-8' }
    }
  }
  return {
    harness,
    plugin,
    call,
    actions,
    invokeCommand,
    disable: () => {
      enabled = false
    }
  }
}

describe('read-only plugin actions through the avatar', () => {
  it.each([
    [AVATAR_LOCAL_HOST_ID, PROJECT],
    [AVATAR_LOCAL_HOST_ID, FOLDER],
    [REMOTE_HOST, PROJECT],
    [REMOTE_HOST, FOLDER]
  ])('reads an issue on %s in %s without asking permission again', async (hostId, projectKey) => {
    const { harness, call, invokeCommand } = setup(hostId, projectKey)
    harness.floor.outcome = 'declined'
    const item = harness.stores.inbox.save(inboxItem({ kind: 'ask', holdKey: 'ask:waiting' }))
    const checked = await harness.gate.invoke(SESSION_ID, { verb: 'avatar.check', args: call })
    expect(checked.result).toMatchObject({ outcome: 'would-run', reasons: [] })
    expect(invokeCommand).not.toHaveBeenCalled()
    expect(await harness.gate.invoke(SESSION_ID, call)).toEqual({ result: ISSUE })
    expect(harness.floor.holds).toEqual([])
    expect(invokeCommand).toHaveBeenCalledExactlyOnceWith(
      'quirky.issues',
      'tools',
      { method: 'call', projectKey, name: 'show', input: { id: 'WRK4-8' } },
      expect.any(Object)
    )
    expect(harness.releases).toEqual([])
    expect(harness.stores.inbox.get(item.id)?.state).toBe('held')
    expect(harness.stores.log.list({ limit: 20 }).some((row) => row.kind === 'action')).toBe(false)
  })

  it.each([
    [AVATAR_LOCAL_HOST_ID, PROJECT],
    [AVATAR_LOCAL_HOST_ID, FOLDER],
    [REMOTE_HOST, PROJECT],
    [REMOTE_HOST, FOLDER]
  ])(
    'recovers issue reads after %s restarts in %s without owner approval',
    async (hostId, projectKey) => {
      for (const name of ['list', 'show']) {
        const { harness, plugin, call, actions, invokeCommand } = setup(hostId, projectKey)
        harness.floor.outcome = 'declined'
        const listed = (await actions()).find(
          (action) => action.projectKey === projectKey && action.name === name
        )
        expect(listed).toMatchObject({ generation: GENERATION, readOnly: true })
        const args = { ...call.args, name, input: name === 'list' ? {} : call.args.input }
        expect(await harness.gate.invoke(SESSION_ID, { ...call, args })).toEqual({ result: ISSUE })

        new PluginGenerations().reconcile([plugin])
        expect(plugin.generation).not.toBe(GENERATION)
        invokeCommand.mockClear()
        await expect(harness.gate.invoke(SESSION_ID, { ...call, args })).rejects.toThrow(
          'stale_generation: No action ran. Call plugins.listActions again on this same host'
        )
        expect(invokeCommand).not.toHaveBeenCalled()

        const refreshed = (await actions()).find(
          (action) => action.projectKey === projectKey && action.name === name
        )
        expect(refreshed).toMatchObject({ generation: plugin.generation, readOnly: true })
        expect(
          await harness.gate.invoke(SESSION_ID, {
            ...call,
            args: { ...args, generation: refreshed?.generation }
          })
        ).toEqual({ result: ISSUE })
        expect(invokeCommand).toHaveBeenLastCalledWith(
          'quirky.issues',
          'tools',
          { method: 'call', projectKey, name, input: args.input },
          expect.any(Object)
        )
        expect(harness.floor.holds).toEqual([])
        expect(harness.releases).toEqual([])
      }
    }
  )

  it.each([AVATAR_LOCAL_HOST_ID, REMOTE_HOST])(
    'recovers an unmarked read after %s restarts without approving or silently repinning it',
    async (hostId) => {
      const { harness, plugin, call, invokeCommand } = setup(hostId)
      const { readOnly: _readOnly, ...args } = call.args
      harness.floor.outcome = 'declined'
      new PluginGenerations().reconcile([plugin])
      // an unmarked read at the old generation gets the gate's refusal, which names the new one
      await expect(harness.gate.invoke(SESSION_ID, { ...call, args })).rejects.toThrow(
        `No action ran. quirky.issues is at generation ${plugin.generation} for ${PROJECT}, not ${GENERATION}. Retry show with that generation. Refresh plugins.listActions only if the retry is refused again. Its input schema is {`
      )
      expect(
        invokeCommand.mock.calls.every(
          ([, , params]) => toolRequest.parse(params).method === 'list'
        )
      ).toBe(true)
      expect(
        await harness.gate.invoke(SESSION_ID, {
          ...call,
          args: { ...args, generation: plugin.generation }
        })
      ).toEqual({ result: ISSUE })
      expect(harness.floor.holds).toEqual([])
      expect(harness.stores.log.list({ limit: 20 }).some((row) => row.kind === 'action')).toBe(
        false
      )
    }
  )

  it.each(['disabled', 'ungranted', 'undeclared', 'device-grant', 'generation'])(
    'rechecks %s authorization if it changes after discovering an unmarked read',
    async (failure) => {
      const { harness, plugin, call, actions, invokeCommand, disable } = setup(REMOTE_HOST)
      harness.rpc.on(REMOTE_HOST, 'plugins.listActions', async () => {
        const catalog = await actions()
        if (failure === 'disabled') {
          disable()
        } else if (failure === 'ungranted') {
          plugin.projectScopes = []
        } else if (failure === 'undeclared') {
          plugin.manifest.contributes.avatarReadActions = undefined
        } else if (failure === 'device-grant') {
          vi.stubEnv('QUIRKY_PLUGIN_DEVICE_SCOPES', '{}')
        } else {
          new PluginGenerations().reconcile([plugin])
        }
        return catalog
      })
      const { readOnly: _readOnly, ...args } = call.args
      await expect(harness.gate.invoke(SESSION_ID, { ...call, args })).rejects.toThrow(
        failure === 'generation' ? 'stale_generation' : 'scope_denied'
      )
      expect(
        invokeCommand.mock.calls.every(
          ([, , params]) => toolRequest.parse(params).method === 'list'
        )
      ).toBe(true)
      expect(harness.floor.holds).toEqual([])
    }
  )

  it.each([
    'unavailable',
    'malformed',
    'old-host',
    'wrong-host',
    'wrong-plugin',
    'wrong-project',
    'wrong-action'
  ])('does not treat an unmarked call as a read with a %s catalog', async (failure) => {
    const { harness, call, actions, invokeCommand } = setup()
    const catalog = await actions()
    invokeCommand.mockClear()
    harness.floor.outcome = 'declined'
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'plugins.listActions', () => {
      if (failure === 'unavailable') {
        throw new Error('host unavailable')
      }
      if (failure === 'malformed') {
        return { actions: catalog }
      }
      if (failure === 'old-host') {
        return catalog.map(({ readOnly: _readOnly, ...action }) => action)
      }
      if (failure === 'wrong-host') {
        return []
      }
      return catalog.map((action) => ({
        ...action,
        ...(failure === 'wrong-plugin' ? { pluginKey: 'other.issues' } : {}),
        ...(failure === 'wrong-project' ? { projectKey: 'folder:other' } : {}),
        ...(failure === 'wrong-action' ? { name: 'other' } : {})
      }))
    })
    harness.rpc.on(REMOTE_HOST, 'plugins.listActions', () => catalog)
    const { readOnly: _readOnly, ...args } = call.args
    // a complete listing without the name sends the call back before any card
    await expect(harness.gate.invoke(SESSION_ID, { ...call, args })).rejects.toMatchObject({
      code: failure === 'wrong-action' ? 'invalid_args' : 'avatar_floor_declined'
    })
    if (failure === 'wrong-action') {
      expect(harness.floor.holds).toEqual([])
    }
    expect(harness.rpc.calls.some(({ hostId }) => hostId === REMOTE_HOST)).toBe(false)
    expect(invokeCommand).not.toHaveBeenCalled()
  })

  it('also reads an issue during an inbox turn without starting work', async () => {
    const { harness, call } = setup()
    harness.session.turn = inboxTurn([])
    expect(await harness.gate.invoke(SESSION_ID, call)).toEqual({ result: ISSUE })
    expect(harness.floor.holds).toEqual([])
    expect(harness.releases).toEqual([])
  })

  it.each(['missing', 'false'])('still holds normal writes with readOnly %s', async (mode) => {
    const { harness, call, invokeCommand } = setup()
    const { readOnly: _readOnly, ...args } = call.args
    const writeArgs = { ...args, name: 'update', ...(mode === 'false' ? { readOnly: false } : {}) }
    harness.floor.outcome = 'declined'
    const checked = await harness.gate.invoke(SESSION_ID, {
      verb: 'avatar.check',
      args: { ...call, args: writeArgs }
    })
    expect(checked.result).toMatchObject({ outcome: 'would-hold', reasons: ['out-of-scope'] })
    await expect(
      harness.gate.invoke(SESSION_ID, { ...call, args: writeArgs })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    // the card reads the issue it names, but the held write never reaches the plugin
    expect(
      invokeCommand.mock.calls.every(([, , params]) => {
        const request = toolRequest.parse(params)
        return request.method === 'list' || request.name === 'show'
      })
    ).toBe(true)
  })

  it.each([AVATAR_LOCAL_HOST_ID, REMOTE_HOST])(
    'rejects a write disguised as a read on %s at the plugin host',
    async (hostId) => {
      const { harness, call, invokeCommand } = setup(hostId)
      await expect(
        harness.gate.invoke(SESSION_ID, { ...call, args: { ...call.args, name: 'update' } })
      ).rejects.toThrow('scope_denied')
      expect(harness.floor.holds).toEqual([])
      expect(invokeCommand).not.toHaveBeenCalled()
    }
  )

  it.each(
    ['disabled', 'ungranted', 'undeclared', 'unpaired'].flatMap((failure) =>
      [false, true].map((stale) => ({ failure, stale }))
    )
  )(
    'does not bypass $failure host authorization with stale generation $stale',
    async ({ failure, stale }) => {
      const { harness, plugin, call, invokeCommand, disable } = setup()
      if (stale) {
        plugin.generation = 'f473bd2b-5295-432b-a3c9-e7bfd9073267'
      }
      if (failure === 'disabled') {
        disable()
      } else if (failure === 'ungranted') {
        plugin.projectScopes = []
      } else if (failure === 'undeclared') {
        plugin.manifest.contributes.avatarReadActions = undefined
      }
      await expect(
        harness.gate.invoke(
          SESSION_ID,
          failure === 'unpaired' ? { ...call, host: 'runtime:unknown' } : call
        )
      ).rejects.toThrow(failure === 'unpaired' ? 'not a paired host' : 'scope_denied')
      expect(harness.floor.holds).toEqual([])
      expect(invokeCommand).not.toHaveBeenCalled()
    }
  )

  it.each([false, true])(
    'keeps paired-device grants enforced with stale generation %s',
    async (stale) => {
      const { harness, plugin, call, actions, invokeCommand } = setup(REMOTE_HOST)
      if (stale) {
        plugin.generation = 'f473bd2b-5295-432b-a3c9-e7bfd9073267'
      }
      vi.stubEnv('QUIRKY_PLUGIN_DEVICE_SCOPES', '{}')
      expect(await actions()).toEqual([])
      await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toThrow('scope_denied')
      expect(invokeCommand).not.toHaveBeenCalled()
    }
  )
})
