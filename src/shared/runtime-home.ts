import { homedir } from 'node:os'

export function resolveRuntimeHome(): string {
  // Bun's os.homedir() does not observe HOME changes made after process startup.
  return (process.platform === 'darwin' && process.versions.bun && process.env.HOME) || homedir()
}
