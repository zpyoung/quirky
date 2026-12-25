import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { HeadlessPairedRuntimeHost } from './headless-paired-runtime-host'
import { expect } from './quirky-app'

// The isolated runtime owns its device registry. Grant only the already-paired
// subject in this disposable profile. No device credentials enter assertions.
async function initialDeviceGrant(
  host: HeadlessPairedRuntimeHost,
  pluginKey: string,
  keys: string[]
) {
  const entries = z
    .array(z.object({ deviceId: z.string() }))
    .parse(JSON.parse(await readFile(join(host.userDataDir, 'quirky-devices.json'), 'utf8')))
  expect(entries.length).toBe(1)
  return { [entries[0].deviceId]: { [pluginKey]: keys } }
}

/** Sets which projects the paired device may see in one plugin; an empty list revokes all. */
export async function setDeviceProjects(
  host: HeadlessPairedRuntimeHost,
  pluginKey: string,
  keys: string[]
) {
  // A restarted server can also have an unclaimed pairing offer. Revoke all
  // access without choosing a new device from that later registry.
  const value = JSON.stringify(keys.length ? await initialDeviceGrant(host, pluginKey, keys) : {})
  host.env.QUIRKY_PLUGIN_DEVICE_SCOPES = value
  await host.app.evaluate((_, grants) => {
    process.env.QUIRKY_PLUGIN_DEVICE_SCOPES = grants
  }, value)
}
