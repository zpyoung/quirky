import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import { isBunCompiledExecutable } from './bun-compiled-executable'

export function resolveRuntimeHome(): string {
  // Bun's os.homedir() does not observe HOME changes made after process startup.
  const usesEmbeddedBun =
    process.platform === 'darwin' &&
    (isBunCompiledExecutable() || (process.versions.bun && process.env.BUN_BE_BUN === '1'))
  const home = process.env.HOME
  return usesEmbeddedBun && home && isAbsolute(home) ? home : homedir()
}
