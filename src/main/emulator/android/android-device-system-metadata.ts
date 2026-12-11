import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { AndroidSdkPaths } from './android-sdk-discovery'
import type { AndroidCommandRunner } from './android-command-runner'
import type { EmulatorDevice } from '../backends/emulator-backend'
import { adbShellArgs, type AndroidAdbDevice } from './adb-devices'

type DeviceMetadata = Pick<EmulatorDevice, 'osVersion' | 'apiLevel'>
type CacheEntry = {
  transportId: string | undefined
  expiresAt: number
  result: Promise<DeviceMetadata | undefined>
}

// Transport IDs detect reconnects; the TTL also bounds staleness across adb server restarts.
const BOOTED_METADATA_TTL_MS = 60_000

export class AndroidDeviceSystemMetadata {
  private adbPath: string | undefined
  private readonly booted = new Map<string, CacheEntry>()

  constructor(private readonly runner: AndroidCommandRunner) {}

  enrich(
    sdk: AndroidSdkPaths,
    running: readonly AndroidAdbDevice[],
    devices: readonly EmulatorDevice[]
  ): Promise<EmulatorDevice[]> {
    if (sdk.adb !== this.adbPath) {
      this.adbPath = sdk.adb
      this.booted.clear()
    }
    const current = new Map(running.map((device) => [device.serial, device]))
    for (const serial of this.booted.keys()) {
      if (!current.has(serial)) {
        this.booted.delete(serial)
      }
    }
    const now = Date.now()
    return Promise.all(
      devices.map(async (device) => {
        const runningDevice = device.state === 'booted' ? current.get(device.id) : undefined
        const metadata = runningDevice
          ? await this.readBooted(sdk.adb, runningDevice, now)
          : device.detail === 'avd'
            ? await readAndroidAvdSystemMetadata(device.id)
            : undefined
        return metadata ? { ...device, ...metadata } : device
      })
    )
  }

  private readBooted(
    adb: string,
    { serial, transportId }: AndroidAdbDevice,
    now: number
  ): Promise<DeviceMetadata | undefined> {
    const previous = this.booted.get(serial)
    if (previous && previous.transportId === transportId && now < previous.expiresAt) {
      return previous.result
    }
    const result = this.runner(adb, adbShellArgs(serial, ['getprop']), { timeoutMs: 5000 })
      .then(({ code, stdout }) => {
        if (code !== 0) {
          return undefined
        }
        const osVersion = stdout.match(/\[ro\.build\.version\.release\]: \[([^\]]+)\]/)?.[1]
        const apiLevel = stdout.match(/\[ro\.build\.version\.sdk\]: \[([^\]]+)\]/)?.[1]
        return osVersion || apiLevel ? { osVersion, apiLevel } : undefined
      })
      .catch(() => undefined)
    const entry = { transportId, expiresAt: now + BOOTED_METADATA_TTL_MS, result }
    this.booted.set(serial, entry)
    void result.then((metadata) => {
      if (!metadata && this.booted.get(serial) === entry) {
        this.booted.delete(serial)
      }
    })
    return result
  }
}

export async function readAndroidAvdSystemMetadata(id: string): Promise<DeviceMetadata> {
  if (/[\\/]/.test(id)) {
    return {}
  }
  const androidHome =
    process.env.ANDROID_USER_HOME ||
    process.env.ANDROID_EMULATOR_HOME ||
    join(homedir(), '.android')
  const avdHome = process.env.ANDROID_AVD_HOME || join(androidHome, 'avd')
  const ini = await readFile(join(avdHome, `${id}.ini`), 'utf8').catch(() => '')
  const configuredPath = ini.match(/^path=(.+)$/m)?.[1]?.trim()
  const avdPath =
    configuredPath && isAbsolute(configuredPath) ? configuredPath : join(avdHome, `${id}.avd`)
  const config = await readFile(join(avdPath, 'config.ini'), 'utf8').catch(() => '')
  const image = config.match(/^image\.sysdir\.1\s*=\s*(.+)$/m)?.[1]?.trim()
  const apiLevel = image?.match(/(?:^|[/\\])android-([^/\\]+)[/\\]/)?.[1]
  if (!image) {
    return {}
  }
  return { apiLevel }
}
