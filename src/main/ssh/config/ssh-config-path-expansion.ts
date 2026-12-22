import { homedir } from 'node:os'
import { join } from 'node:path'

export function resolveSshConfigHomePath(filepath: string): string {
  if (filepath === '~') {
    return homedir()
  }
  if (filepath.startsWith('~/')) {
    return join(homedir(), filepath.slice(2))
  }
  return filepath
}
