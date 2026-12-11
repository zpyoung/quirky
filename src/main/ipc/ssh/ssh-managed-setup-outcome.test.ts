import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as AppEnvironmentModule from '../../../shared/app-environment'

const mocks = await vi.hoisted(async () => {
  // Vitest hoists the IPC mocks before any static imports.
  const { createSshIpcMocks } = await import('./ssh-ipc-module-mocks')
  return { ...createSshIpcMocks(), exec: vi.fn(), deps: vi.fn(), userDataPath: '' }
})

vi.mock('electron', () => mocks.electron)
vi.mock('../../../shared/app-environment', async (importOriginal) => ({
  ...(await importOriginal<typeof AppEnvironmentModule>()),
  getAppEnvironment: () => ({ getPath: () => mocks.userDataPath, getVersion: () => '1.0.0' })
}))
vi.mock('../../ssh/config/ssh-config-host-picker', () => mocks.sshConfigHostPicker)
vi.mock('../../ssh/connection/ssh-connection-store', () => mocks.sshConnectionStore)
vi.mock('../../ssh/connection/ssh-connection-manager', () => mocks.sshConnectionManager)
vi.mock('../../ssh/ssh-channel-multiplexer', () => mocks.sshChannelMultiplexer)
vi.mock('../../ssh/port-forwarding/ssh-port-forward', () => mocks.sshPortForward)
vi.mock('./ssh-port-scanner', () => mocks.sshPortScanner)
vi.mock('./ssh-host-server-on-connect-wiring', () => ({ hostServerOnConnectDeps: mocks.deps }))
vi.mock(import('../../ssh/remote-exec/remote-exec-command'), async (importOriginal) => ({
  ...(await importOriginal()),
  execCommand: mocks.exec
}))
vi.mock(import('../../ssh/legacy-relay/legacy-relay-bridge-registry'), async (importOriginal) => ({
  ...(await importOriginal()),
  startLegacyRelayBridge: vi.fn(async () => {})
}))

import type { SshTarget } from '../../../shared/ssh-types'
import { admitSshConnectionStateForAuthorityReconciliation } from '../../../shared/ssh-retained-payload-admission'
import { launchQuirkydSlotAndAwaitReadiness } from '../../ssh/quirkyd-active-readiness'
import type { QuirkydHostTransport } from '../../ssh/quirkyd-host-transport'
import { startLegacyRelayBridge } from '../../ssh/legacy-relay/legacy-relay-bridge-registry'
import { hostServerDepsStub } from '../../ssh/ssh-host-server-on-connect-test-deps'
import { getRemoteHostPlatform } from '../../ssh/ssh-remote-platform'
import { createSshIpcHarness } from './ssh-ipc-test-harness'

const target: SshTarget = {
  id: 'ssh-bootstrap-fixture',
  label: 'Bootstrap fixture',
  host: 'bootstrap.invalid',
  port: 22,
  username: 'test'
}
const fullVersion = '1.0.0+123456789abc'
const buildHash = '123456789abcdef0'
const diagnostic = 'Fixture: server exited before opening its listener.'
const retryMessage = 'Quirky couldn’t start its server on this host. Try connecting again.'
const harness = createSshIpcHarness(mocks)

function connect() {
  return harness.handlers.get('ssh:connect')!(null, { targetId: target.id })
}

function publishedStates() {
  return harness.mockWindow.webContents.send.mock.calls.flatMap(([name, payload]) => {
    if (name !== 'ssh:state-changed' || payload.targetId !== target.id) {
      return []
    }
    const state = admitSshConnectionStateForAuthorityReconciliation(payload.state, target.id)
    return state ? [state] : []
  })
}

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(mocks.userDataPath, { recursive: true, force: true })
})

it('reports a failed bootstrap to the caller and host, then connects only on a successful retry', async () => {
  mocks.userDataPath = mkdtempSync(join(tmpdir(), 'ssh-bootstrap-outcome-'))
  await harness.reset()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  mocks.mockSshStore.getTarget.mockReturnValue(target)
  const conn: QuirkydHostTransport = {
    getTarget: () => target,
    getConnectGeneration: () => 1,
    usesSystemSshTransport: () => false,
    exec: vi.fn(async () => {
      throw new Error('Unexpected transport exec')
    }),
    writeFile: vi.fn(async () => {
      throw new Error('Unexpected transport write')
    }),
    uploadDirectory: vi.fn(async () => {
      throw new Error('Unexpected transport upload')
    })
  }
  const deploy = vi.fn(async () => {
    const readiness = await launchQuirkydSlotAndAwaitReadiness(
      {
        conn,
        host: getRemoteHostPlatform('darwin-arm64'),
        sleep: async () => {
          throw new Error('Unexpected bootstrap wait')
        }
      },
      {
        remoteInstallDir: `/fixture/quirkyd-${fullVersion}`,
        activationRoot: '/fixture/activation',
        userDataDir: '/fixture/profile',
        nodePath: '/fixture/node',
        bindHost: '127.0.0.1',
        port: 6768,
        fullVersion
      },
      { fullVersion, buildHash }
    )
    return {
      outcome: 'created' as const,
      activeVersion: fullVersion,
      environment: {
        id: 'env-bootstrap',
        name: target.label,
        createdAt: 1,
        updatedAt: 1,
        lastUsedAt: null,
        runtimeId: readiness.runtimeId,
        endpoints: [],
        preferredEndpointId: 'fixture'
      }
    }
  })
  mocks.deps.mockReturnValue(hostServerDepsStub({ isEmptyHost: () => true, deploy }))
  mocks.exec
    .mockRejectedValue(new Error('Unexpected command after bootstrap'))
    .mockResolvedValueOnce('1234\n')
    .mockResolvedValueOnce('QUIRKYD_LAUNCH_EXITED\n')
    .mockResolvedValueOnce(`${diagnostic}\n`)

  await expect(connect()).rejects.toThrow(retryMessage)
  expect(publishedStates()).toEqual([
    expect.objectContaining({
      status: 'error',
      error: retryMessage,
      managedServer: {
        kind: 'relay',
        reason: 'failed',
        detail: expect.stringContaining(diagnostic)
      }
    })
  ])
  expect(warn).toHaveBeenCalledWith(
    expect.stringContaining('Managed Quirky server setup failed'),
    expect.objectContaining({ message: expect.stringContaining(diagnostic) })
  )
  expect(warn.mock.calls.flat().map(String).join('\n')).not.toMatch(/using the relay|falling back/i)
  expect(startLegacyRelayBridge).not.toHaveBeenCalled()
  expect(mocks.mockConnectionManager.connect).not.toHaveBeenCalled()
  expect(deploy).toHaveBeenCalledOnce()
  expect(mocks.exec).toHaveBeenCalledTimes(3)

  mocks.exec.mockResolvedValueOnce('1235\n').mockResolvedValueOnce(
    `${JSON.stringify({
      type: 'quirky_server_ready',
      runtimeId: 'runtime-bootstrap',
      boundEndpoint: 'ws://127.0.0.1:6768',
      health: {
        platform: 'darwin',
        buildHash,
        buildVersion: fullVersion,
        terminalDaemon: {
          state: 'live',
          ownsFreshSessions: true,
          selfTest: { ok: true, coverage: 'pty-spawn' }
        }
      }
    })}\n`
  )
  const connected = {
    targetId: target.id,
    status: 'connected',
    error: null,
    managedServer: { kind: 'managed', environmentId: 'env-bootstrap' }
  }
  await expect(connect()).resolves.toMatchObject(connected)
  expect(publishedStates().at(-1)).toMatchObject(connected)
  expect(deploy).toHaveBeenCalledTimes(2)
  expect(mocks.exec).toHaveBeenCalledTimes(5)
  expect(warn).toHaveBeenCalledTimes(1)
})
