import { homedir } from 'node:os'
import { posix } from 'node:path'

function listVsCodeCliInstallPaths(command: string): string[] {
  if (command !== 'code' && command !== 'code-insiders') {
    return []
  }
  // The bundled macOS CLI is named `code` for both stable and Insiders.
  const cli = posix.join(
    command === 'code-insiders' ? 'Visual Studio Code - Insiders.app' : 'Visual Studio Code.app',
    'Contents/Resources/app/bin/code'
  )
  return [posix.join('/Applications', cli), posix.join(homedir(), 'Applications', cli)]
}

/** VS Code's bundled CLI, for GUI launches whose PATH lacks the optional `code` shim. */
export function findInstalledVsCodeCli(
  command: string,
  platform: NodeJS.Platform,
  fileExists: (path: string) => boolean
): string | null {
  if (platform !== 'darwin') {
    return null
  }
  return listVsCodeCliInstallPaths(command).find((path) => fileExists(path)) ?? null
}
