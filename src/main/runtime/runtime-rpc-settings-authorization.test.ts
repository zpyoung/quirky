import './rpc/unused-default-rpc-methods.test-fixture'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createGlobalSettingsFixture } from '../../shared/global-settings-test-fixture'
import { TERMINAL_QUICK_COMMANDS_RUNTIME_CAPABILITY } from '../../shared/protocol-version'
import { ActivityTrailStore } from './activity-trail/activity-trail-store'
import { devicePrincipalOf } from './device-principal'
import { DeviceRegistry } from './device-registry'
import { DEVICE_REGISTRY_FILENAME } from './mobile-pairing-files'
import { PublicEventBus } from './public-events/public-event-bus'
import type { QuirkyRuntimeService } from './quirky-runtime'
import { CLIENT_UI_METHODS } from './rpc/methods/client-ui'
import type { AuthenticatedMobileSocket } from './rpc/mobile-socket-wiring'
import { RuntimeClientSettingsController } from './runtime-client-settings'
import { QuirkyRuntimeRpcServer } from './runtime-rpc'

let userDataPath: string

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'quirky-settings-authorization-'))
})

afterEach(() => rmSync(userDataPath, { recursive: true, force: true }))

function inertHost() {
  const settings = createGlobalSettingsFixture({ nestWorkspaces: true, nestedWorkerMaxDepth: 1 })
  const controller = new RuntimeClientSettingsController({
    getSettings: () => settings,
    updateSettings: (updates) => Object.assign(settings, updates)
  })
  const activityTrail = new ActivityTrailStore({ bus: new PublicEventBus(), getWindow: () => null })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the settings RPCs and server construction use this service.
  const runtime = {
    activityTrail,
    configureNotificationDismissalStore: () => {},
    getRuntimeId: () => 'settings-lab',
    getClientSettings: () => controller.get(),
    updateClientSettings: (...args: Parameters<typeof controller.update>) =>
      controller.update(...args)
  } as unknown as QuirkyRuntimeService
  const server = new QuirkyRuntimeRpcServer({ runtime, userDataPath, methods: CLIENT_UI_METHODS })
  return { server, settings, activityTrail }
}

describe('settings authorization at the host', () => {
  it.each([
    { deviceId: 'runtime', scope: 'runtime' },
    { deviceId: 'desktop-control', scope: 'runtime', grants: ['desktop-control'] },
    { deviceId: 'mobile', scope: 'mobile' },
    { deviceId: 'delegated-phone', scope: 'mobile', parentDeviceId: 'runtime' },
    { deviceId: 'older-row-without-scope' }
  ])('keeps $deviceId on the strict settings contract', async (device) => {
    const { server, settings, activityTrail } = inertHost()
    writeFileSync(
      join(userDataPath, DEVICE_REGISTRY_FILENAME),
      JSON.stringify([
        {
          ...device,
          name: device.deviceId,
          pairedAt: 1,
          lastSeenAt: 1,
          credentialKind: 'device-key',
          devicePublicKeyB64: Buffer.alloc(32, 5).toString('base64')
        }
      ])
    )
    const registry = new DeviceRegistry(userDataPath)
    server['deviceRegistry'] = registry
    const row = registry.getDevice(device.deviceId)
    if (!row) {
      throw new Error('Inert device row did not load')
    }
    const socket: AuthenticatedMobileSocket = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the transport is not started and the WebSocket object is never used.
      ws: {} as AuthenticatedMobileSocket['ws'],
      connectionId: 'lab-connection',
      device: devicePrincipalOf(row),
      transcriptHashB64: null,
      clientCapabilities: [TERMINAL_QUICK_COMMANDS_RUNTIME_CAPABILITY],
      transport: { transport: 'direct' }
    }
    const call = async (method: string, extra?: Record<string, unknown>) => {
      let reply: unknown
      await server['handleWebSocketMessage'](
        JSON.stringify({ id: 'settings', method, ...extra }),
        (response) => {
          reply = JSON.parse(response)
        },
        () => {},
        undefined,
        undefined,
        null,
        socket
      )
      return reply
    }

    expect(await call('settings.get')).toMatchObject({
      ok: true,
      result: { settings: { nestWorkspaces: true } }
    })
    expect(
      await call('settings.update', {
        params: { nestWorkspaces: false, nestedWorkerMaxDepth: 5 },
        publicContract: 1,
        confirm: true
      })
    ).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    expect(settings).toMatchObject({ nestWorkspaces: true, nestedWorkerMaxDepth: 1 })
    expect(activityTrail.list()).toEqual([])

    expect(await call('settings.update', { params: { nestWorkspaces: false } })).toMatchObject({
      ok: true,
      result: { settings: { nestWorkspaces: false } }
    })
    expect(settings).toMatchObject({ nestWorkspaces: false, nestedWorkerMaxDepth: 1 })
    const activity = activityTrail.list()
    expect(activity).toMatchObject([
      {
        caller: {
          deviceId: device.deviceId,
          kind: device.scope === 'runtime' ? 'remote' : 'mobile'
        },
        method: 'settings.update'
      }
    ])
    expect(activity[0]).not.toHaveProperty('changedSettings')
  })

  it('keeps local CLI and public agent calls on the same allowlist after socket authentication', async () => {
    const { server, settings } = inertHost()
    for (const envelope of [{}, { publicContract: 1, confirm: true, caller: { role: 'brain' } }]) {
      const response = await server['handleMessage'](
        JSON.stringify({
          id: 'settings',
          authToken: server['authToken'],
          method: 'settings.update',
          params: { nestWorkspaces: false, nestedWorkerMaxDepth: 5 },
          ...envelope
        })
      )
      expect(response).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    }
    expect(settings).toMatchObject({ nestWorkspaces: true, nestedWorkerMaxDepth: 1 })
  })
})
