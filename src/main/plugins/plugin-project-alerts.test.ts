import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { RuntimeMobileNotificationController } from '../runtime/runtime-mobile-notification-controller'
import { sendProjectAlert } from './plugin-project-alerts'
import { PluginWorkflowStore, jobClaim } from './plugin-workflow-store'

const projectKey = 'project:a'
const pluginKey = 'lab.notebook'
const notebook = {
  manifestVersion: 1,
  pluginApi: 2,
  publisher: 'lab',
  id: 'notebook',
  name: 'Notebook',
  version: '1.0.0',
  engines: { quirky: '>=2.0.0' },
  main: 'worker.mjs',
  requires: { commands: 1, projects: 1, invocation: 1, projectAlerts: 1, jobs: 1 },
  capabilities: [{ kind: 'projects:read' }, { kind: 'jobs:own' }, { kind: 'projectAlerts:send' }],
  contributes: {
    commands: [{ id: 'check', title: 'Check notes' }],
    jobs: [{ id: 'review', command: 'check', version: 1 }]
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
})

/** A claimed job of a notebook plugin granted one project, over a real receipt store. */
async function claimedNotebookJob(now?: () => number) {
  const plugin = {
    manifest: pluginManifestSchema.parse(notebook),
    pluginKey,
    rootDir: '/notebook',
    isDev: false,
    contentHash: null,
    consentFingerprint: '',
    projectScopes: [projectKey]
  }
  const db = new PluginWorkflowStore(':memory:', undefined, now)
  onTestFinished(() => db.close())
  const guard = new Int32Array(new SharedArrayBuffer(4))
  Atomics.store(guard, 0, 1)
  const identity = {
    guard,
    pluginKey,
    projectId: projectKey,
    scope: 'notes',
    generation: randomUUID(),
    launchLimit: 0,
    schema: 1,
    handlers: [{ id: 'review', version: 1 }]
  }
  const call = async (name: string, input: unknown) => db.run(identity, name, input)
  await call('jobs.enqueue', {
    handler: 'review',
    version: 1,
    dueAt: 1,
    operationId: 'review',
    checkpoint: null
  })
  const claim = async () => jobClaim.parse(await call('claim', {}))!.lease
  const message = {
    lease: await claim(),
    projectKey,
    operationId: 'reminder',
    title: 'Note due',
    body: 'Private',
    to: ['mobile']
  }
  return { plugin, call, claim, message }
}

it('limits live and replayed notebook alerts to the original authorized devices and job', async () => {
  const { plugin, call, message } = await claimedNotebookJob()
  const { lease } = message
  const controller = new RuntimeMobileNotificationController()
  const dispatch = vi.fn(controller.dispatchPlugin.bind(controller))
  const send = (input: unknown) => sendProjectAlert(plugin, input, call, () => {}, dispatch)
  const phone = vi.fn(),
    stranger = vi.fn(),
    unscoped = vi.fn()
  controller.onDispatched(phone, 'phone')
  controller.onDispatched(stranger, 'stranger')
  controller.onDispatched(unscoped)
  const grants = (devices: string[]) =>
    vi.stubEnv(
      'QUIRKY_PLUGIN_DEVICE_SCOPES',
      JSON.stringify(Object.fromEntries(devices.map((id) => [id, { [pluginKey]: [projectKey] }])))
    )
  grants(['phone'])
  await expect(send({ ...message, projectKey: 'project:b' })).rejects.toThrow('scope_denied')
  await expect(send({ ...message, lease: { ...lease, token: randomUUID() } })).rejects.toThrow(
    'stale_lease'
  )
  await send(message)
  await send(message)
  await expect(send({ ...message, body: 'Changed' })).rejects.toThrow('revision_conflict')
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect(phone).toHaveBeenCalledWith(expect.objectContaining({ title: 'lab.notebook: Note due' }))
  expect(unscoped).not.toHaveBeenCalled()
  expect(stranger).not.toHaveBeenCalled()
  const replay = (device?: string) => controller.getMissedSince(0, controller.getEpoch(), device)
  expect(replay()).toEqual([])
  expect(replay('phone')).toHaveLength(1)
  grants(['stranger'])
  expect(replay('stranger')).toEqual([])
  expect(replay('phone')).toEqual([])
  grants(['phone'])
  plugin.projectScopes = []
  expect(replay('phone')).toEqual([])
  await expect(send(message)).rejects.toThrow('scope_denied')

  // A grant lost during delivery refuses the caller, but the delivery stays recorded.
  plugin.projectScopes = [projectKey]
  const late = { ...message, operationId: 'late' }
  dispatch.mockImplementationOnce(async () => {
    plugin.projectScopes = []
    return { delivered: true }
  })
  await expect(send(late)).rejects.toThrow('scope_denied')
  plugin.projectScopes = [projectKey]
  await expect(send(late)).resolves.toEqual({ delivered: true })
  expect(dispatch).toHaveBeenCalledTimes(2)
})

it('tells a worker whose lease ran out during delivery, and gives the next lease the result', async () => {
  let now = 1000
  const { plugin, call, claim, message } = await claimedNotebookJob(() => now)
  const dispatch = vi.fn(async () => {
    now += 60_001
    return { delivered: true }
  })
  const send = (input: unknown) => sendProjectAlert(plugin, input, call, () => {}, dispatch)
  await expect(send(message)).rejects.toThrow('stale_lease')
  await expect(send({ ...message, lease: await claim() })).resolves.toEqual({ delivered: true })
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it('sends nothing and returns no recorded result when the grant is lost after the receipt is read', async () => {
  const { plugin, call, message } = await claimedNotebookJob()
  const dispatch = vi.fn(async () => ({ delivered: true }))
  const revokedAfterAuthorize = async (name: string, input: unknown) => {
    const answer = await call(name, input)
    if (name === 'authorize') {
      plugin.projectScopes = []
    }
    return answer
  }
  const send = (through = call) => sendProjectAlert(plugin, message, through, () => {}, dispatch)
  await expect(send(revokedAfterAuthorize)).rejects.toThrow('scope_denied')
  expect(dispatch).not.toHaveBeenCalled()
  plugin.projectScopes = [projectKey]
  await expect(send()).resolves.toEqual({ delivered: true })
  await expect(send(revokedAfterAuthorize)).rejects.toThrow('scope_denied')
  expect(dispatch).toHaveBeenCalledTimes(1)
})
