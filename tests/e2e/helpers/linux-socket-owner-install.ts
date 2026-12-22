import { chmodSync, copyFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

/**
 * Puts a socket owner helper beside the Electron binary on Linux runners, where no bundled one
 * exists and paired browser pages and port forwards would otherwise refuse to start.
 */
export function installLinuxSocketOwnerHelper(root: string): void {
  if (process.platform !== 'linux') {
    return
  }
  const electronPath: unknown = createRequire(path.join(root, 'package.json'))('electron')
  if (typeof electronPath !== 'string') {
    throw new Error('[e2e] Could not resolve the Electron executable')
  }
  const helperPath = path.join(path.dirname(electronPath), 'quirky-socket-owner')
  copyFileSync(
    path.join(root, 'tests', 'e2e', 'helpers', 'linux-socket-owner-helper.py'),
    helperPath
  )
  chmodSync(helperPath, 0o755)
}
