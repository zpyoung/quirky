import './rpc/unused-default-rpc-methods.test-fixture'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  BUILD,
  FOLDER,
  liveResourceHost,
  PROJECT,
  readerManifest,
  WORKTREE_WORKSPACE
} from '../plugins/live-resource-host.test-fixture'
import { decrypt } from '../../shared/e2ee-crypto'
import { pairedResourceMessage } from '../../shared/plugins/paired-live-resources'
import { pairedManifest, READER } from '../plugins/paired-resource-link.test-fixture'
import { QuirkyRuntimeService } from './quirky-runtime'
import { pairedLiveResourceMethods } from './rpc/methods/plugins-live-resources'
import { QuirkyRuntimeRpcServer } from './runtime-rpc'
import {
  authenticateMobileWsSession,
  createEncryptedWsResponseReader,
  sendEncryptedWsRequest,
  waitForWsClose
} from './runtime-rpc-mobile-ws-test-harness'
import { sleep, waitFor } from './runtime-rpc-test-harness'

afterEach(() => vi.unstubAllEnvs())

it('streams a worktree and a folder to a phone until it is unpaired during a read', async () => {
  const host = liveResourceHost()
  const provider = host.install(pairedManifest())
  host.install(readerManifest())
  const server = new QuirkyRuntimeRpcServer({
    runtime: new QuirkyRuntimeService(),
    userDataPath: mkdtempSync(join(tmpdir(), 'quirky-runtime-rpc-')),
    enableWebSocket: true,
    wsPort: 0,
    methods: pairedLiveResourceMethods(() => ({
      whenReady: async () => {},
      workflows: host.workflows
    }))
  })
  await server.start()
  try {
    const offer = server.createPairingOffer({
      address: '127.0.0.1',
      name: 'mobile-test',
      scope: 'mobile'
    })
    if (!offer.available) {
      throw new Error('WebSocket pairing unavailable')
    }
    vi.stubEnv(
      'QUIRKY_PLUGIN_DEVICE_SCOPES',
      JSON.stringify({ [offer.deviceId]: { [READER]: [PROJECT, FOLDER] } })
    )
    const session = await authenticateMobileWsSession(offer.pairingUrl)
    const responses = createEncryptedWsResponseReader(session)
    const subscribe = async (workspace: string) => {
      sendEncryptedWsRequest(session, {
        id: workspace,
        method: 'plugins.liveResources.subscribe',
        params: {
          handle: crypto.randomUUID(),
          contracts: [1],
          schemas: [1, 2],
          reader: READER,
          workspace,
          resource: BUILD
        }
      })
      return [await responses.next(workspace), await responses.next(workspace)]
    }
    const [ready, first] = await subscribe(WORKTREE_WORKSPACE)
    expect(ready).toMatchObject({ result: { type: 'ready', projectKey: PROJECT } })
    expect(first).toMatchObject({ result: { sequence: 1, frame: { kind: 'snapshot' } } })
    const [folder] = await subscribe(FOLDER)
    expect(folder).toMatchObject({ result: { type: 'ready', projectKey: FOLDER } })

    const message = pairedResourceMessage.parse(ready.result)
    const stream = message.type === 'ready' ? message.stream : ''
    sendEncryptedWsRequest(session, {
      id: 'ack',
      method: 'plugins.liveResources.acknowledge',
      params: { stream, sequence: 1 }
    })
    expect(await responses.next('ack')).toMatchObject({ result: { held: true } })

    const gate = Promise.withResolvers<void>()
    host.hooks.answer = async (request) => {
      await gate.promise
      return host.source.answer(request)
    }
    host.source.set(BUILD.key, { title: 'Secret plan', status: 'passed' })
    const changed = () =>
      provider.call('liveResources.changed', {
        projectKey: PROJECT,
        type: BUILD.type,
        key: BUILD.key
      })
    const reads = host.calls.length
    await changed()
    await waitFor(() => host.calls.length > reads)

    const late: (string | null)[] = []
    session.ws.on('message', (data) => late.push(decrypt(data.toString(), session.sharedKey)))
    await server.revokeMobileDevice(offer.deviceId)
    gate.resolve()
    await waitForWsClose(session.ws)
    await changed()
    await sleep(250)
    expect(JSON.stringify(late)).not.toMatch(/Secret plan|frame/)
    expect(host.calls).toHaveLength(reads + 1)
  } finally {
    await server.stop()
    host.workflows.close()
  }
}, 15_000)
