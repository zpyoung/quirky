import { join } from 'node:path'

export type AndroidSdkPaths = {
  /** Null when only a standalone adb (e.g. Homebrew android-platform-tools) was found. */
  sdkRoot: string | null
  adb: string
  /** Null without the SDK emulator package: physical devices work, AVDs are unavailable. */
  emulator: string | null
}

export type DiscoverAndroidSdkOptions = {
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  homedir: string
  exists: (path: string) => boolean
  findAdbOnPath: () => string | null
}

// Pure/dependency-injected: every external input (env, platform, homedir, fs probe)
// is a parameter so the resolver is unit-testable; Phase B wires the real I/O.
export function discoverAndroidSdk(options: DiscoverAndroidSdkOptions): AndroidSdkPaths | null {
  const { env, platform, homedir, exists } = options

  let adbOnly: AndroidSdkPaths | undefined
  // Prefer a full SDK so AVDs stay available when an adb-only root comes first.
  for (const sdkRoot of candidateSdkRoots(env, platform, homedir)) {
    const adb = join(sdkRoot, 'platform-tools', 'adb')
    if (!exists(adb)) {
      continue
    }
    const emulator = join(sdkRoot, 'emulator', 'emulator')
    if (exists(emulator)) {
      return { sdkRoot, adb, emulator }
    }
    adbOnly ??= { sdkRoot, adb, emulator: null }
  }
  if (adbOnly) {
    return adbOnly
  }
  const adb = options.findAdbOnPath()
  return adb ? { sdkRoot: null, adb, emulator: null } : null
}

function candidateSdkRoots(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  homedir: string
): string[] {
  const roots: string[] = []
  if (env.ANDROID_HOME) {
    roots.push(env.ANDROID_HOME)
  }
  if (env.ANDROID_SDK_ROOT) {
    roots.push(env.ANDROID_SDK_ROOT)
  }
  roots.push(
    platform === 'darwin'
      ? join(homedir, 'Library', 'Android', 'sdk')
      : join(homedir, 'Android', 'Sdk')
  )
  return roots
}
