import { describe, expect, it, vi } from 'vitest'
import type { AndroidCommandResult, AndroidCommandRunner } from './android-command-runner'
import type { AndroidSdkPaths } from './android-sdk-discovery'
import {
  findRunningAvdSerial,
  listAndroidDevices,
  mergeAndroidDevices
} from './android-device-inventory'
import { AndroidDeviceSystemMetadata } from './android-device-system-metadata'
import { parseAdbDevices } from './adb-devices'

const SDK: AndroidSdkPaths = {
  sdkRoot: '/sdk',
  adb: '/sdk/adb',
  emulator: '/sdk/emulator'
}

const ok = (stdout: string): AndroidCommandResult => ({ stdout, stderr: '', code: 0 })

function runner(handler: (binary: string, joinedArgs: string) => string): AndroidCommandRunner {
  return async (binary, args) => ok(handler(binary, args.join(' ')))
}

describe('mergeAndroidDevices', () => {
  it('labels running emulators by AVD name and lists unbooted AVDs as shutdown', () => {
    const running = parseAdbDevices('List of devices attached\nemulator-5554\tdevice model:Pixel_7')
    const devices = mergeAndroidDevices(
      running,
      ['Pixel_7', 'Pixel_Tablet'],
      new Map([['emulator-5554', 'Pixel_7']])
    )
    expect(devices).toEqual([
      {
        backend: 'android',
        id: 'emulator-5554',
        name: 'Pixel_7',
        state: 'booted',
        detail: 'emulator',
        isAvailable: true
      },
      {
        backend: 'android',
        id: 'Pixel_Tablet',
        name: 'Pixel_Tablet',
        state: 'shutdown',
        detail: 'avd',
        isAvailable: true
      }
    ])
  })

  it('falls back to the model then serial for unnamed physical devices', () => {
    const running = parseAdbDevices('List of devices attached\nABC123\tdevice model:Pixel_8')
    const devices = mergeAndroidDevices(running, [], new Map())
    expect(devices[0]).toMatchObject({ id: 'ABC123', name: 'Pixel_8', detail: 'device' })
  })
})

describe('listAndroidDevices', () => {
  it('queries adb + emulator and resolves running AVD names', async () => {
    const fake = vi.fn(
      runner((binary, a) => {
        if (binary === SDK.adb && a === 'devices -l') {
          return 'List of devices attached\nemulator-5554\tdevice'
        }
        if (binary === SDK.emulator && a === '-list-avds') {
          return 'Pixel_7'
        }
        if (binary === SDK.adb && a === '-s emulator-5554 emu avd name') {
          return 'Pixel_7\nOK'
        }
        if (binary === SDK.adb && a === '-s emulator-5554 shell getprop') {
          return '[ro.build.version.release]: [16]\n[ro.build.version.sdk]: [36]'
        }
        return ''
      })
    )
    const devices = await listAndroidDevices(fake, SDK, new AndroidDeviceSystemMetadata(fake))
    expect(devices).toHaveLength(1)
    expect(devices[0]).toMatchObject({
      id: 'emulator-5554',
      name: 'Pixel_7',
      state: 'booted',
      osVersion: '16',
      apiLevel: '36'
    })
  })

  it('shares getprop across overlapping refreshes and reloads on a new adb transport', async () => {
    let transport = 1
    let reads = 0
    const fake = runner((_binary, args) => {
      if (args === 'devices -l') {
        return `List of devices attached\nUSB123\tdevice transport_id:${transport}`
      }
      if (args.endsWith('getprop')) {
        reads++
        return `[ro.build.version.sdk]: [${transport === 1 ? 35 : 36}]`
      }
      return ''
    })
    const metadata = new AndroidDeviceSystemMetadata(fake)

    const [first, second] = await Promise.all([
      listAndroidDevices(fake, SDK, metadata),
      listAndroidDevices(fake, SDK, metadata)
    ])
    expect(first[0]?.apiLevel).toBe('35')
    expect(second[0]?.apiLevel).toBe('35')
    expect(reads).toBe(1)

    transport = 2
    expect((await listAndroidDevices(fake, SDK, metadata))[0]?.apiLevel).toBe('36')
    expect(reads).toBe(2)
  })

  it('retries unavailable metadata and forgets disconnected devices', async () => {
    let connected = true
    let apiLevel: string | undefined
    const fake: AndroidCommandRunner = async (_binary, args) => {
      if (args[0] === 'devices') {
        return ok(connected ? 'USB123\tdevice transport_id:1' : '')
      }
      if (args.at(-1) === 'getprop') {
        return apiLevel
          ? ok(`[ro.build.version.sdk]: [${apiLevel}]`)
          : { stdout: '', stderr: 'device not ready', code: 1 }
      }
      return ok('')
    }
    const metadata = new AndroidDeviceSystemMetadata(fake)

    expect((await listAndroidDevices(fake, SDK, metadata))[0]?.apiLevel).toBeUndefined()
    apiLevel = '35'
    expect((await listAndroidDevices(fake, SDK, metadata))[0]?.apiLevel).toBe('35')

    connected = false
    expect(await listAndroidDevices(fake, SDK, metadata)).toEqual([])
    connected = true
    apiLevel = '36'
    expect((await listAndroidDevices(fake, SDK, metadata))[0]?.apiLevel).toBe('36')
  })
})

describe('findRunningAvdSerial', () => {
  it('returns the serial whose AVD name matches', async () => {
    const fake = runner((binary, a) =>
      binary === SDK.adb && a === '-s emulator-5554 emu avd name' ? 'Pixel_7\nOK' : ''
    )
    const running = parseAdbDevices('List of devices attached\nemulator-5554\tdevice')
    expect(await findRunningAvdSerial(fake, SDK, 'Pixel_7', running)).toBe('emulator-5554')
    expect(await findRunningAvdSerial(fake, SDK, 'Other', running)).toBeNull()
  })
})

describe('listAndroidDevices adb-only hosts', () => {
  it('lists USB devices without running the emulator binary', async () => {
    const binaries: string[] = []
    const fake = runner((binary, a) => {
      binaries.push(binary)
      return a === 'devices -l' ? 'List of devices attached\n721a6f41\tdevice model:M2007J17C' : ''
    })
    const adbOnly: AndroidSdkPaths = { sdkRoot: null, adb: '/usr/bin/adb', emulator: null }
    const devices = await listAndroidDevices(fake, adbOnly)
    expect(devices).toEqual([expect.objectContaining({ id: '721a6f41', detail: 'device' })])
    expect(binaries.every((binary) => binary === '/usr/bin/adb')).toBe(true)
  })
})
