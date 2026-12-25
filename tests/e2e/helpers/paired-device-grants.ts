import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { HeadlessPairedRuntimeHost } from './headless-paired-runtime-host'
import { expect } from './quirky-app'

type PairedHost = Pick<HeadlessPairedRuntimeHost, 'app' | 'env' | 'userDataDir'>

// The isolated runtime owns its device registry. Grant only the already-paired
// subjects in this disposable profile. No device credentials enter assertions.
async function pairedDevices(host: PairedHost, count: number) {
  const entries = z
    .array(z.object({ deviceId: z.string() }))
    .parse(JSON.parse(await readFile(join(host.userDataDir, 'quirky-devices.json'), 'utf8')))
  expect(entries.length).toBe(count)
  return entries.map(({ deviceId }) => deviceId)
}

export async function setDeviceProjects(
  host: PairedHost,
  pluginKey: string,
  keys: string[],
  devices = 1
) {
  // A restarted server can also have an unclaimed pairing offer. Revoke all
  // access without choosing a new device from that later registry.
  const value = JSON.stringify(
    keys.length
      ? Object.fromEntries(
          (await pairedDevices(host, devices)).map((id) => [id, { [pluginKey]: keys }])
        )
      : {}
  )
  host.env.QUIRKY_PLUGIN_DEVICE_SCOPES = value
  await host.app.evaluate((_, grants) => {
    process.env.QUIRKY_PLUGIN_DEVICE_SCOPES = grants
  }, value)
}
