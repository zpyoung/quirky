import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { ElectronApplication } from '@stablyai/playwright-test'
import type { HeadlessPairedRuntimeHost } from './headless-paired-runtime-host'
import { expect } from './quirky-app'

type PairedHost = Pick<HeadlessPairedRuntimeHost, 'app' | 'env' | 'userDataDir'>

async function deviceIds(userDataDir: string): Promise<string[]> {
  return z
    .array(z.object({ deviceId: z.string() }))
    .parse(JSON.parse(await readFile(join(userDataDir, 'quirky-devices.json'), 'utf8')))
    .map(({ deviceId }) => deviceId)
}

// The isolated runtime owns its device registry. Grant only the already-paired
// subjects in this disposable profile. No device credentials enter assertions.
async function pairedDevices(host: PairedHost, count: number) {
  // A browser adds its own key right after it signed in with the pairing code.
  await expect.poll(async () => (await deviceIds(host.userDataDir)).length).toBe(count)
  return deviceIds(host.userDataDir)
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

export const setDeviceProjects = (
  host: PairedHost,
  pluginKey: string,
  keys: string[],
  devices = 1
) => setDeviceGrants(host, keys.length ? { [pluginKey]: keys } : {}, devices)

/** Replaces every grant these devices have. */
export async function setDeviceGrants(
  host: PairedHost,
  granted: Record<string, string[]>,
  devices = 1
) {
  // A restarted server can also have an unclaimed pairing offer. Revoke all
  // access without choosing a new device from that later registry.
  const value = JSON.stringify(
    Object.keys(granted).length > 0
      ? Object.fromEntries((await pairedDevices(host, devices)).map((id) => [id, granted]))
      : {}
  )
  await writeDeviceGrants(host, value)
}

/** Also grants devices a restarted server may have added, once at least this many are paired. */
export async function grantEveryDevice(
  host: PairedHost,
  pluginKey: string,
  keys: string[],
  paired: number
) {
  const ids = async () => deviceIds(host.userDataDir)
  await expect.poll(async () => (await ids()).length).toBeGreaterThanOrEqual(paired)
  const grants = (await ids()).map((id) => [id, { [pluginKey]: keys }] as const)
  await writeDeviceGrants(host, JSON.stringify(Object.fromEntries(grants)))
}

async function writeDeviceGrants(host: PairedHost, value: string) {
  host.env.QUIRKY_PLUGIN_DEVICE_SCOPES = value
  await host.app.evaluate((_, grants) => {
    process.env.QUIRKY_PLUGIN_DEVICE_SCOPES = grants
  }, value)
}
