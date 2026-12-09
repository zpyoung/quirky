import { homedir } from 'node:os'
import { isBunCompiledExecutable } from './bun-compiled-executable'

export function resolveRuntimeHome(): string {
  // Bun's os.homedir() does not observe HOME changes made after process startup.
  const usesEmbeddedBun =
    process.platform === 'darwin' &&
    (isBunCompiledExecutable() || (process.versions.bun && process.env.BUN_BE_BUN === '1'))
  return (usesEmbeddedBun && process.env.HOME) || homedir()
}
