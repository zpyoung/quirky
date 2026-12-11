import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { AgentCliUpdateCheckResult } from '../../shared/agent-cli-update'
import { pairedRuntimeConnectionFromOffer } from '../../shared/paired-runtime-connection'
import { parsePairingCode } from '../../shared/pairing'
import { sendRemoteRuntimeRequest } from '../../shared/remote-runtime-client'
import {
  checkAgentCliUpdates,
  runAgentCliUpdate
} from '../agent-cli-update/agent-cli-update-service'
import { QuirkyRuntimeService } from './quirky-runtime'
import { readRuntimeMetadata } from './runtime-metadata'
import { QuirkyRuntimeRpcServer } from './runtime-rpc'
import { sendRequest } from './runtime-rpc-test-harness'
import { makeStore } from './runtime-rpc-worktree-store-fixtures'

vi.mock('../agent-cli-update/agent-cli-update-service', () => ({
  checkAgentCliUpdates: vi.fn(),
  runAgentCliUpdate: vi.fn()
}))

it('keeps paired phone reads on their owner and denies writes even when other phone updates are enabled', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'quirky-cli-update-pairing-'))
  const servers: QuirkyRuntimeRpcServer[] = []
  async function startHost(name: string) {
    const userDataPath = join(directory, name)
    await mkdir(userDataPath)
    const fixture = makeStore()
    const store = {
      ...fixture,
      getSettings: () => ({
        ...fixture.getSettings(),
        workspaceDir: userDataPath,
        allowPairedPhoneUpdates: true
      })
    }
    // SAFETY: the narrow fixture supplies the only store data these RPCs and server startup read.
    const runtime = new QuirkyRuntimeService(store as never)
    const server = new QuirkyRuntimeRpcServer({
      runtime,
      userDataPath,
      enableWebSocket: true,
      pinnedBindHost: '127.0.0.1',
      wsPort: 0
    })
    servers.push(server)
    await server.start()
    const offer = server.createPairingOffer({
      address: '127.0.0.1',
      reach: 'this-computer',
      scope: 'mobile'
    })
    const phone = offer.available && parsePairingCode(offer.pairingUrl)
    const owner = readRuntimeMetadata(userDataPath)
    const ownerEndpoint = owner?.transports[0]?.endpoint
    if (!phone || !owner || !ownerEndpoint) {
      throw new Error(`Could not start fixture host ${name}`)
    }
    const connection = pairedRuntimeConnectionFromOffer(phone)
    return {
      server,
      check: () => sendRemoteRuntimeRequest(connection, 'agentCliUpdate.check', undefined, 2_000),
      phoneRun: () =>
        sendRemoteRuntimeRequest(connection, 'agentCliUpdate.run', { agent: 'grok' }, 2_000),
      ownerRun: () =>
        sendRequest(ownerEndpoint, {
          id: 'owner-run',
          authToken: owner.authToken,
          method: 'agentCliUpdate.run',
          params: { agent: 'grok' }
        })
    }
  }
  const updates = (latestVersion: string): AgentCliUpdateCheckResult => ({
    updates: [
      { agent: 'grok', installedVersion: '1.0.0', latestVersion, action: { kind: 'update' } }
    ],
    updating: null
  })
  const check = vi.mocked(checkAgentCliUpdates).mockImplementation(async ({ workspaceDir }) => {
    if (workspaceDir === join(directory, 'Studio')) {
      return updates('2.0.0')
    }
    if (workspaceDir === join(directory, 'Travel')) {
      return updates('3.0.0')
    }
    throw new Error('Read arrived on the wrong host')
  })
  const run = vi
    .mocked(runAgentCliUpdate)
    .mockResolvedValue({ ok: true, verification: 'version_changed' })
  try {
    const studio = await startHost('Studio')
    const travel = await startHost('Travel')
    await expect(studio.check()).resolves.toMatchObject({ ok: true, result: updates('2.0.0') })
    await expect(travel.check()).resolves.toMatchObject({ ok: true, result: updates('3.0.0') })
    await expect(studio.phoneRun()).resolves.toMatchObject({
      ok: false,
      error: { code: 'forbidden' }
    })
    await expect(travel.phoneRun()).resolves.toMatchObject({
      ok: false,
      error: { code: 'forbidden' }
    })
    expect(run).not.toHaveBeenCalled()
    await expect(studio.ownerRun()).resolves.toMatchObject({
      ok: true,
      result: { ok: true, verification: 'version_changed' }
    })
    expect(run).toHaveBeenCalledExactlyOnceWith(
      'grok',
      expect.objectContaining({ workspaceDir: join(directory, 'Studio') })
    )

    await studio.server.stop()
    await expect(studio.check()).rejects.toMatchObject({ code: 'remote_runtime_unavailable' })
    expect(check).toHaveBeenCalledTimes(2)
    await expect(travel.check()).resolves.toMatchObject({ ok: true, result: updates('3.0.0') })
  } finally {
    await Promise.all(servers.map((server) => server.stop()))
    await rm(directory, { recursive: true, force: true })
  }
})
