import { getAppEnvironment, hasAppEnvironment } from './app-environment'

export function getQuirkyCliCommandNameForPlatform(platform: NodeJS.Platform): string {
  if (platform === 'linux') {
    return 'quirky-ide'
  }
  if (platform === 'win32') {
    return 'quirky.cmd'
  }
  return 'quirky'
}

/** The GNOME-conflict `quirky-ide` rename is desktop-only: SSH relays and headless Quirky servers put plain `quirky` on PATH. */
export function skipsLinuxQuirkyCliRename(isRemote: boolean | undefined): boolean {
  if (isRemote) {
    return true
  }
  // Only a headless server publishes its own launcher; Windows ones (WSL launches) keep the rename.
  const launcher = hasAppEnvironment() ? getAppEnvironment().getCliLauncherPath?.() : null
  return launcher?.endsWith('/quirky') ?? false
}
