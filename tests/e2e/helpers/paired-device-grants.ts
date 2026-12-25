import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { HeadlessPairedRuntimeHost } from './headless-paired-runtime-host'
import { expect } from './quirky-app'

// The isolated runtime owns its device registry. Grant only the already-paired
// subjects in this disposable profile. No device credentials enter assertions.
async function pairedDevices(host: HeadlessPairedRuntimeHost) {
  const entries = z
    .array(z.object({ deviceId: z.string() }))
    .parse(JSON.parse(await readFile(join(host.userDataDir, 'quirky-devices.json'), 'utf8')))
  return entries.map(({ deviceId }) => deviceId)
}

async function grantDevices(host: HeadlessPairedRuntimeHost, grants: Record<string, object>) {
  const value = JSON.stringify(grants)
  host.env.QUIRKY_PLUGIN_DEVICE_SCOPES = value
  await host.app.evaluate((_, grants) => {
    process.env.QUIRKY_PLUGIN_DEVICE_SCOPES = grants
  }, value)
}

export async function setDeviceProjects(
  host: HeadlessPairedRuntimeHost,
  pluginKey: string,
  keys: string[]
) {
  // A restarted server can also have an unclaimed pairing offer. Revoke all
  // access without choosing a new device from that later registry.
  const devices = keys.length ? await pairedDevices(host) : []
  if (keys.length) {
    expect(devices.length).toBe(1)
  }
  await grantDevices(
    host,
    Object.fromEntries(devices.map((device) => [device, { [pluginKey]: keys }]))
  )
}

export async function grantEveryDevice(
  host: HeadlessPairedRuntimeHost,
  pluginKey: string,
  keys: string[]
) {
  const devices = await pairedDevices(host)
  await grantDevices(
    host,
    Object.fromEntries(devices.map((device) => [device, { [pluginKey]: keys }]))
  )
}
