import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { ElectronApplication } from '@stablyai/playwright-test'
import type { HeadlessPairedRuntimeHost } from './headless-paired-runtime-host'
import { expect } from './quirky-app'

async function deviceIds(userDataDir: string): Promise<string[]> {
  return z
    .array(z.object({ deviceId: z.string() }))
    .parse(JSON.parse(await readFile(join(userDataDir, 'quirky-devices.json'), 'utf8')))
    .map(({ deviceId }) => deviceId)
}

// The isolated runtime owns its device registry. Grant only the already-paired
// subject in this disposable profile. No device credentials enter assertions.
async function pairedDevice(host: HeadlessPairedRuntimeHost) {
  const ids = await deviceIds(host.userDataDir)
  expect(ids.length).toBe(1)
  return ids[0]
}

/** Gives every device paired to this desktop the same projects of one plugin, or none. */
export async function setEveryDeviceProjects(
  app: ElectronApplication,
  pluginKey: string,
  keys: string[]
) {
  const ids = await deviceIds(await app.evaluate(({ app: main }) => main.getPath('userData')))
  const grants = keys.length ? ids.map((id) => [id, { [pluginKey]: keys }] as const) : []
  await app.evaluate(
    (_, value) => {
      process.env.QUIRKY_PLUGIN_DEVICE_SCOPES = value
    },
    JSON.stringify(Object.fromEntries(grants))
  )
}

export async function setDeviceProjects(
  host: HeadlessPairedRuntimeHost,
  pluginKey: string,
  keys: string[]
) {
  // A restarted server can also have an unclaimed pairing offer. Revoke all
  // access without choosing a new device from that later registry.
  const value = JSON.stringify(
    keys.length ? { [await pairedDevice(host)]: { [pluginKey]: keys } } : {}
  )
  host.env.QUIRKY_PLUGIN_DEVICE_SCOPES = value
  await host.app.evaluate((_, grants) => {
    process.env.QUIRKY_PLUGIN_DEVICE_SCOPES = grants
  }, value)
}
