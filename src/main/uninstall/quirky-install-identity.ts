import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { QuirkyUninstallInstallKind } from '../../shared/uninstall/quirky-uninstall-types'

export type QuirkyInstallIdentity = {
  installKind: QuirkyUninstallInstallKind
  appPath: string | null
  /** Another Quirky build that runs the same ~/.quirky hook scripts. */
  otherQuirkyBuildName: string | null
}

export type QuirkyInstallIdentityInput = {
  isPackaged: boolean
  /** The running Quirky executable (Electron's `exe` path). */
  exePath: string
  homeDir: string
  readText?: (path: string) => Promise<string | null>
  listDir?: (path: string) => Promise<string[]>
}

// Every channel ships this bundle id; see config/electron-builder.config.cjs.
const QUIRKY_BUNDLE_ID = 'com.zpyoung.quirky'

function readTextOrNull(path: string): Promise<string | null> {
  return readFile(path, 'utf8').catch(() => null)
}

function listDirOrEmpty(path: string): Promise<string[]> {
  return readdir(path).catch(() => [])
}

function macBundleOf(exePath: string): string | null {
  const index = exePath.indexOf('.app/')
  return index === -1 ? null : exePath.slice(0, index + '.app'.length)
}

async function otherMacBuild(
  input: Required<QuirkyInstallIdentityInput>,
  own: string | null
): Promise<string | null> {
  for (const dir of ['/Applications', join(input.homeDir, 'Applications')]) {
    for (const name of await input.listDir(dir)) {
      const bundle = join(dir, name)
      if (!name.endsWith('.app') || bundle === own) {
        continue
      }
      const plist = await input.readText(join(bundle, 'Contents', 'Info.plist'))
      if (plist?.includes(`<string>${QUIRKY_BUNDLE_ID}</string>`)) {
        return basename(name, '.app')
      }
    }
  }
  return null
}

export async function resolveQuirkyInstallIdentity(
  raw: QuirkyInstallIdentityInput
): Promise<QuirkyInstallIdentity> {
  const input: Required<QuirkyInstallIdentityInput> = {
    readText: readTextOrNull,
    listDir: listDirOrEmpty,
    ...raw
  }
  const appPath = input.isPackaged ? macBundleOf(input.exePath) : null
  const otherQuirkyBuildName = await otherMacBuild(input, appPath)
  return { installKind: appPath ? 'mac-app' : 'unknown', appPath, otherQuirkyBuildName }
}
