import { accessSync, constants, existsSync } from 'node:fs'
import { arch, platform } from 'node:os'
import { dirname, join } from 'node:path'
import { ensureDependencyBinaryExecutable } from '../browser/agent-browser-dependency-binary'
import { isBunCompiledExecutable } from '../../shared/bun-compiled-executable'
import { resolveQuirkydInstallRoot } from './quirkyd-app-paths'

export function quirkydAgentBrowserNativeName(
  platformName: NodeJS.Platform,
  architecture: string
): string {
  const ext = platformName === 'win32' ? '.exe' : ''
  return `agent-browser-${platformName}-${architecture}${ext}`
}

export function resolveQuirkydAgentBrowserBinary(): string | null {
  const name = quirkydAgentBrowserNativeName(platform(), arch())
  const candidates = isBunCompiledExecutable()
    ? [{ path: join(resolveQuirkydInstallRoot(), name), dependency: false }]
    : [
        { path: join(dirname(process.argv[1] ?? __filename), name), dependency: false },
        {
          path: join(process.cwd(), 'node_modules', 'agent-browser', 'bin', name),
          dependency: true
        }
      ]
  for (const { path: candidate, dependency } of candidates) {
    if (!existsSync(candidate)) {
      continue
    }
    try {
      if (dependency) {
        ensureDependencyBinaryExecutable(candidate)
      }
      accessSync(candidate, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
      return candidate
    } catch {
      // Keep searching; a copied but non-executable binary is not a provider.
    }
  }
  return null
}
