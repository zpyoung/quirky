import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { HeadlessPairedRuntimeHost } from './headless-paired-runtime-host'
import { expect } from './quirky-app'

// The isolated runtime owns its device registry. Grant only the already-paired
// subject in this disposable profile. No device credentials enter assertions.
async function pairedDevice(host: HeadlessPairedRuntimeHost) {
  const entries = z
    .array(z.object({ deviceId: z.string() }))
    .parse(JSON.parse(await readFile(join(host.userDataDir, 'quirky-devices.json'), 'utf8')))
  expect(entries.length).toBe(1)
  return entries[0].deviceId
}

export const setDeviceProjects = (
  host: HeadlessPairedRuntimeHost,
  pluginKey: string,
  keys: string[]
) => setDeviceGrants(host, keys.length ? { [pluginKey]: keys } : {})

/** Replaces every grant this device has. */
export async function setDeviceGrants(
  host: HeadlessPairedRuntimeHost,
  granted: Record<string, string[]>
) {
  // A restarted server can also have an unclaimed pairing offer. Revoke all
  // access without choosing a new device from that later registry.
  const value = JSON.stringify(
    Object.keys(granted).length > 0 ? { [await pairedDevice(host)]: granted } : {}
  )
  host.env.QUIRKY_PLUGIN_DEVICE_SCOPES = value
  await host.app.evaluate((_, grants) => {
    process.env.QUIRKY_PLUGIN_DEVICE_SCOPES = grants
  }, value)
}
