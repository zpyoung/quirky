import { expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginWorkerHandle } from './plugin-host-process'
import { sendPluginRequest, type RequestScope } from './plugin-requests'

const projectKey = 'folder:notes'
const archive = { pluginKey: 'lab.archive', name: 'append', version: 1 }
const record = { pluginKey: 'lab.index', name: 'record', version: 1, dependencies: [archive] }
const outer = {
  pluginKey: record.pluginKey,
  name: record.name,
  version: record.version,
  projectKey,
  input: {}
}
const inner = { ...archive, projectKey, input: { text: 'Note' } }

function plugin(id: string, contributes: unknown, dependencies = false): ValidDiscoveredPlugin {
  const pluginKey = 'lab.' + id
  return {
    pluginKey,
    rootDir: '/' + id,
    isDev: false,
    contentHash: null,
    projectScopes: [projectKey, 'folder:other'],
    generation: 'one',
    consentFingerprint: id,
    manifest: pluginManifestSchema.parse({
      manifestVersion: 1,
      pluginApi: 2,
      publisher: 'lab',
      id,
      name: id,
      version: '1.0.0',
      main: 'worker.mjs',
      engines: { quirky: '>=2.0.0' },
      requires: {
        commands: 1,
        projects: 1,
        invocation: 1,
        requests: 1,
        ...(dependencies ? { 'requests.dependencies': 1 } : {})
      },
      capabilities: [{ kind: 'projects:read' }, { kind: 'requests:send' }],
      contributes
    })
  }
}

it('binds request dependencies to an explicit, unambiguous route with no back edges', () => {
  expect(() => plugin('notes', { requests: [record] })).toThrow()
  for (const dependencies of [
    [],
    [archive, archive],
    [{ ...archive, pluginKey: 'lab.notes' }],
    [{ ...archive, pluginKey: 'lab.index' }],
    [{ ...archive, pluginKey: 'invalid' }]
  ]) {
    expect(() => plugin('notes', { requests: [{ ...record, dependencies }] }, true)).toThrow()
  }
  expect(() => plugin('notes', { requests: [record, record] }, true)).toThrow()
})

function fixtures() {
  const notes = plugin('notes', { requests: [record] }, true)
  const index = plugin(
    'index',
    {
      provides: [{ name: 'record', version: 1, handler: 'save', consumers: [notes.pluginKey] }],
      requests: [
        { ...archive, dependencies: [{ pluginKey: 'lab.backup', name: 'copy', version: 1 }] },
        { ...archive, name: 'remove' }
      ]
    },
    true
  )
  const storage = plugin('archive', {
    provides: [{ name: 'append', version: 1, handler: 'append', consumers: [index.pluginKey] }]
  })
  const plugins = new Map([notes, index, storage].map((p) => [p.pluginKey, p]))
  const denied = new Set<string>()
  let active = true
  const append = vi.fn<PluginWorkerHandle['invokeCommand']>(async () => ({ uid: 'entry' }))
  let nested: (scope: RequestScope) => Promise<unknown> = async () => ({})
  const save: PluginWorkerHandle['invokeCommand'] = async (
    _id,
    _input,
    _invocation,
    dependency
  ) => {
    expect(dependency).toBeTypeOf('function')
    return nested({ dependency, check: vi.fn() })
  }
  const ensure = vi.fn(async (p: ValidDiscoveredPlugin): Promise<PluginWorkerHandle> => ({
    commands: [],
    invokeCommand: p.pluginKey === index.pluginKey ? save : append,
    deliverEvent: vi.fn(),
    lastActivityAt: () => 0,
    inFlightCount: () => 0,
    dispose: async () => {},
    kill: vi.fn(),
    onExit: vi.fn()
  }))
  const send = (caller: ValidDiscoveredPlugin, input: unknown, scope: RequestScope) =>
    sendPluginRequest(
      caller,
      input,
      (key) => plugins.get(key),
      (p) => !denied.has(p.pluginKey),
      ensure,
      scope
    )
  return {
    notes,
    index,
    storage,
    denied,
    plugins,
    append,
    ensure,
    expire: () => {
      active = false
    },
    invoke: (fn: typeof nested) => {
      nested = fn
      return send(notes, outer, {
        check: () => {
          if (!active) {
            throw new Error('stale_generation')
          }
        }
      })
    },
    send: (scope: RequestScope, input: unknown = inner) => send(index, input, scope)
  }
}

it('uses the intermediate identity and prevents a third hop even when the second route declares one', async () => {
  const f = fixtures()
  await expect(
    f.invoke(async (scope) => {
      for (const input of [
        { ...inner, projectKey: 'folder:other' },
        { ...inner, name: 'remove' },
        { ...inner, pluginKey: 'lab.notes' },
        { ...inner, version: 2 }
      ]) {
        await expect(f.send(scope, input)).rejects.toThrow('scope_denied')
      }
      expect(f.ensure).toHaveBeenCalledTimes(1)
      return f.send(scope)
    })
  ).resolves.toEqual({ available: true, result: { available: true, result: { uid: 'entry' } } })
  expect(f.append).toHaveBeenCalledWith('append', inner.input, {
    kind: 'plugin',
    subject: f.index.pluginKey,
    projectKeys: [projectKey],
    authority: expect.any(String)
  })
})

it('preserves the unavailable outcome and enforces the downstream project grant', async () => {
  const f = fixtures()
  f.denied.add(f.storage.pluginKey)
  await expect(f.invoke(f.send)).resolves.toEqual({
    available: true,
    result: { available: false, reason: 'not_enabled' }
  })
  f.denied.clear()
  f.plugins.set(f.storage.pluginKey, { ...f.storage, projectScopes: ['folder:other'] })
  await expect(f.invoke(f.send)).rejects.toThrow('scope_denied')
  expect(f.append).not.toHaveBeenCalled()
})

it('rechecks upstream grants and invocation liveness during activation and after the write', async () => {
  for (const revoke of ['grant', 'identity', 'command']) {
    const f = fixtures()
    await expect(
      f.invoke(async (scope) => {
        const pending = f.send(scope)
        if (revoke === 'grant') {
          f.denied.add(f.notes.pluginKey)
        } else if (revoke === 'identity') {
          f.plugins.set(f.notes.pluginKey, { ...f.notes, consentFingerprint: 'changed' })
        } else {
          f.expire()
        }
        return pending
      })
    ).rejects.toThrow('stale_generation')
    expect(f.append).not.toHaveBeenCalled()
  }
  const f = fixtures()
  f.append.mockImplementation(async () => {
    f.denied.add(f.notes.pluginKey)
    return { uid: 'entry' }
  })
  await expect(f.invoke(f.send)).rejects.toThrow('stale_generation')
  expect(f.append).toHaveBeenCalledOnce()
})
