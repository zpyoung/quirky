import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { discoverAndroidSdk } from './android-sdk-discovery'
import type { DiscoverAndroidSdkOptions } from './android-sdk-discovery'

// Fake `exists` predicate: only paths placed in the set are reported present.
const existsIn = (paths: Iterable<string>): ((path: string) => boolean) => {
  const set = new Set(paths)
  return (path: string) => set.has(path)
}

const adbFor = (sdkRoot: string): string => join(sdkRoot, 'platform-tools', 'adb')
const emulatorFor = (sdkRoot: string): string => join(sdkRoot, 'emulator', 'emulator')
const sdkToolsFor = (sdkRoot: string): string[] => [adbFor(sdkRoot), emulatorFor(sdkRoot)]

describe('discoverAndroidSdk', () => {
  it('prefers ANDROID_HOME when its adb exists', () => {
    const sdkRoot = '/opt/android-home'
    const options: DiscoverAndroidSdkOptions = {
      env: { ANDROID_HOME: sdkRoot, ANDROID_SDK_ROOT: '/opt/android-sdk-root' },
      platform: 'linux',
      homedir: '/home/erik',
      exists: existsIn(sdkToolsFor(sdkRoot)),
      findAdbOnPath: () => null
    }

    expect(discoverAndroidSdk(options)).toEqual({
      sdkRoot,
      adb: join(sdkRoot, 'platform-tools', 'adb'),
      emulator: join(sdkRoot, 'emulator', 'emulator')
    })
  })

  it('falls back to ANDROID_SDK_ROOT when ANDROID_HOME adb is missing', () => {
    const sdkRoot = '/opt/android-sdk-root'
    const result = discoverAndroidSdk({
      env: { ANDROID_HOME: '/opt/android-home', ANDROID_SDK_ROOT: sdkRoot },
      platform: 'linux',
      homedir: '/home/erik',
      exists: existsIn(sdkToolsFor(sdkRoot)),
      findAdbOnPath: () => null
    })

    expect(result?.sdkRoot).toBe(sdkRoot)
  })

  it('ignores empty ANDROID_HOME / ANDROID_SDK_ROOT values', () => {
    const home = '/home/erik'
    const sdkRoot = join(home, 'Android', 'Sdk')
    const result = discoverAndroidSdk({
      env: { ANDROID_HOME: '', ANDROID_SDK_ROOT: '' },
      platform: 'linux',
      homedir: home,
      exists: existsIn(sdkToolsFor(sdkRoot)),
      findAdbOnPath: () => null
    })

    expect(result?.sdkRoot).toBe(sdkRoot)
  })

  it('uses the darwin default SDK location with unsuffixed tools', () => {
    const home = '/Users/erik'
    const sdkRoot = join(home, 'Library', 'Android', 'sdk')
    const result = discoverAndroidSdk({
      env: {},
      platform: 'darwin',
      homedir: home,
      exists: existsIn(sdkToolsFor(sdkRoot)),
      findAdbOnPath: () => null
    })

    expect(result).toEqual({
      sdkRoot,
      adb: join(sdkRoot, 'platform-tools', 'adb'),
      emulator: join(sdkRoot, 'emulator', 'emulator')
    })
  })

  it('uses the linux default SDK location', () => {
    const home = '/home/erik'
    const sdkRoot = join(home, 'Android', 'Sdk')
    const result = discoverAndroidSdk({
      env: {},
      platform: 'linux',
      homedir: home,
      exists: existsIn(sdkToolsFor(sdkRoot)),
      findAdbOnPath: () => null
    })

    expect(result?.sdkRoot).toBe(sdkRoot)
  })

  it('returns null when no candidate adb exists', () => {
    const result = discoverAndroidSdk({
      env: { ANDROID_HOME: '/opt/a', ANDROID_SDK_ROOT: '/opt/b' },
      platform: 'linux',
      homedir: '/home/erik',
      exists: () => false,
      findAdbOnPath: () => null
    })

    expect(result).toBeNull()
  })
})

describe('discoverAndroidSdk adb-only hosts', () => {
  const home = '/home/dev'
  const defaultRoot = join(home, 'Android', 'Sdk')

  function discover(files: string[], env: NodeJS.ProcessEnv = {}, pathAdb: string | null = null) {
    return discoverAndroidSdk({
      env,
      platform: 'linux',
      homedir: home,
      exists: existsIn(files),
      findAdbOnPath: () => pathAdb
    })
  }

  it('accepts an SDK root with platform-tools but no emulator package', () => {
    expect(discover([adbFor(defaultRoot)])).toEqual({
      sdkRoot: defaultRoot,
      adb: adbFor(defaultRoot),
      emulator: null
    })
  })

  it('prefers a full SDK over an earlier adb-only root', () => {
    const adbOnly = '/opt/platform-tools-only'
    expect(
      discover([adbFor(adbOnly), ...sdkToolsFor(defaultRoot)], {
        ANDROID_HOME: adbOnly
      })
    ).toEqual({
      sdkRoot: defaultRoot,
      adb: adbFor(defaultRoot),
      emulator: emulatorFor(defaultRoot)
    })
  })

  it('falls back to a standalone adb on PATH when no SDK root has one', () => {
    expect(discover([], {}, '/opt/homebrew/bin/adb')).toEqual({
      sdkRoot: null,
      adb: '/opt/homebrew/bin/adb',
      emulator: null
    })
    expect(discover([])).toBeNull()
  })
})
