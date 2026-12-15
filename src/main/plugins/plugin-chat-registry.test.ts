import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { chatView, validateChatAction } from '../../shared/plugins/chat-workflow'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { createPluginWorkerRuntime } from './plugin-host-runtime'
import { PluginChatRegistry } from './plugin-chat-registry'
import { PluginContentVerifier } from './plugin-content-integrity'

const manifest = pluginManifestSchema.parse(
  JSON.parse(
    readFileSync('examples/plugins/check-in/quirky-plugin.json', 'utf8').replace(
      '__FIRST_V2_HOST__',
      '1.0.0'
    )
  )
)
const contribution = manifest.contributes.chatWorkflows![0]!
function source(pluginKey: string): ValidDiscoveredPlugin {
  return {
    pluginKey,
    rootDir: '/tmp/check-in',
    manifest,
    isDev: true,
    contentHash: null,
    consentFingerprint: 'approved',
    generation: 'g1',
    revision: 'r1',
    grantKey: 'dev.folder',
    projectId: 'p'
  }
}

it('rejects unknown grants, reserved slash commands, duplicate IDs and public handler aliases', () => {
  const routes = (...items: unknown[]) =>
    pluginManifestSchema.safeParse({ ...manifest, contributes: { chatWorkflows: items } }).success
  expect(routes({ ...contribution, slashCommand: 'compact' })).toBe(false)
  expect(routes({ ...contribution, extra: true })).toBe(false)
  expect(routes(contribution, contribution)).toBe(false)
  for (const patch of [
    { capabilities: manifest.capabilities.slice(1) },
    { pluginApi: 1 },
    { requires: { commands: 1, 'chat.workflows': 2 } },
    {
      contributes: {
        ...manifest.contributes,
        commands: [{ id: contribution.handler, title: 'Call' }]
      }
    }
  ]) {
    expect(pluginManifestSchema.safeParse({ ...manifest, ...patch }).success).toBe(false)
  }
})

it('rejects colliding providers in either order and revocation while a handler is starting', async () => {
  const first = source('lab.check-in')
  const second = source('lab.other')
  let approved = [first, second]
  const invokeCommand = vi.fn()
  const registry = new PluginChatRegistry(
    () => approved,
    async () => {
      approved = []
      return {
        commands: [contribution.handler],
        invokeCommand,
        deliverEvent: vi.fn(),
        lastActivityAt: Date.now,
        inFlightCount: () => 0,
        dispose: async () => {},
        kill: vi.fn(),
        onExit: vi.fn()
      }
    },
    new PluginContentVerifier()
  )
  expect(registry.list()).toEqual([])
  approved.reverse()
  expect(registry.list()).toEqual([])
  approved = [first]
  const route = registry.list()[0]!
  expect(() => registry.resolve(route.pluginKey, route.workflow.id, 'q')).toThrow('scope_denied')
  await expect(
    registry.transition(route, 'p', {
      version: 1,
      schemaVersion: 1,
      operationId: 'start',
      state: null,
      revision: 0,
      event: { kind: 'start', text: '' },
      locale: 'en',
      provider: 'codex',
      workspace: 'folder',
      preferences: {},
      skills: []
    })
  ).rejects.toThrow('scope_denied')
  expect(invokeCommand).not.toHaveBeenCalled()
})

it('validates submitted choices against the published view', () => {
  const view = chatView.parse({
    version: 1,
    stepId: 'status',
    title: 'Status',
    blocks: [
      {
        id: 'report',
        fields: [
          {
            kind: 'single',
            id: 'progress',
            label: 'Progress',
            choices: [{ id: 'ready', label: 'Ready' }],
            required: true
          }
        ],
        actions: [{ id: 'send', label: 'Send', submit: true }]
      }
    ]
  })
  const submit = (value: string) =>
    validateChatAction(view, { kind: 'action', id: 'send', values: { progress: value } })
  expect(submit('ready')?.id).toBe('send')
  expect(() => submit('forged')).toThrow()
  expect(() => validateChatAction(view, { kind: 'action', id: 'delete', values: {} })).toThrow()
})

it('supplies frozen workflow inputs without host methods and refuses normal registration', async () => {
  for (const type of ['workflow', 'command']) {
    const send = vi.fn()
    const runtime = createPluginWorkerRuntime({
      send,
      exit: vi.fn(),
      importModule: async () => ({
        default: {
          prepare(
            registry: Record<string, (id: string, f: (v: { state: unknown }) => boolean) => void>
          ) {
            registry[type]!(
              contribution.handler,
              (v) => Object.isFrozen(v.state) && Object.keys(v).length === 1
            )
          }
        }
      })
    })
    await runtime.handleMessage({
      type: 'init',
      pluginId: 'lab.check-in',
      pluginRoot: '/fixture',
      mainEntry: 'worker.mjs',
      grantedCapabilities: [],
      prepare: {
        activationId: 'b5e54848-efc5-4761-bb8a-756fa2b26003',
        commands: [contribution.handler],
        workflows: [contribution.handler],
        contracts: { 'chat.workflows': 1 }
      }
    })
    if (type === 'command') {
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'fatal' }))
      continue
    }
    await runtime.handleMessage({
      type: 'invokeCommand',
      commandId: contribution.handler,
      callId: 1,
      args: { state: {} }
    })
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'commandResult', ok: true, value: true })
    )
  }
})
