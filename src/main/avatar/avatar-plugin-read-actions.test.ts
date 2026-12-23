import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import { runAvatarAction } from '../plugins/plugin-avatar-actions'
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
  const invokeCommand = vi.fn(async () => ISSUE)
  const host: Parameters<typeof runAvatarAction>[0] = {
    options: { projectId: undefined },
    whenReady: async () => {},
    getDiscovered: () => [plugin],
    findValidPlugin: (key) => (key === plugin.pluginKey ? plugin : null),
    activationState: () => (enabled ? 'approved' : 'disabled'),
    invokeCommand
  }
  harness.rpc.on(hostId, 'plugins.runAction', (params) =>
    runAvatarAction(
      host,
      SESSION_ID,
      PluginRunActionParams.parse(params),
      hostId === AVATAR_LOCAL_HOST_ID ? undefined : { kind: 'paired-device', subject: 'phone' }
    )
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
    expect(invokeCommand).not.toHaveBeenCalled()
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

  it.each(['stale', 'disabled', 'ungranted', 'undeclared', 'unpaired'])(
    'does not bypass %s host authorization',
    async (failure) => {
      const { harness, plugin, call, invokeCommand, disable } = setup()
      if (failure === 'stale') {
        plugin.generation = 'f473bd2b-5295-432b-a3c9-e7bfd9073267'
      } else if (failure === 'disabled') {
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

  it('keeps paired-device project grants enforced', async () => {
    const { harness, call, invokeCommand } = setup(REMOTE_HOST)
    vi.stubEnv('QUIRKY_PLUGIN_DEVICE_SCOPES', '{}')
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toThrow('scope_denied')
    expect(invokeCommand).not.toHaveBeenCalled()
  })
})
