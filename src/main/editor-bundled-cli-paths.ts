import { homedir } from 'node:os'
import { posix } from 'node:path'

function listMacApplicationsPaths(bundleRelativePath: string): string[] {
  return [
    posix.join('/Applications', bundleRelativePath),
    posix.join(homedir(), 'Applications', bundleRelativePath)
  ]
}

function listBundledCliPaths(command: string): string[] {
  if (command === 'code' || command === 'code-insiders') {
    // The bundled macOS CLI is named `code` for both stable and Insiders.
    return listMacApplicationsPaths(
      posix.join(
        command === 'code-insiders'
          ? 'Visual Studio Code - Insiders.app'
          : 'Visual Studio Code.app',
        'Contents/Resources/app/bin/code'
      )
    )
  }
  if (command === 'zed') {
    // Zed's Install CLI symlinks `zed` to this binary, which locates its app bundle from its own path.
    return ['Zed.app', 'Zed Preview.app', 'Zed Nightly.app'].flatMap((app) =>
      listMacApplicationsPaths(posix.join(app, 'Contents/MacOS/cli'))
    )
  }
  return []
}

/** An editor's bundled CLI, for GUI launches whose PATH lacks its optional shim (`code`, `zed`). */
export function findBundledEditorCli(
  command: string,
  platform: NodeJS.Platform,
  fileExists: (path: string) => boolean
): string | null {
  if (platform !== 'darwin') {
    return null
  }
  return listBundledCliPaths(command).find((path) => fileExists(path)) ?? null
}
