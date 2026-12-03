import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { promisify } from 'node:util'
import { LSOF_NONBLOCKING_ARGS } from '../shared/lsof-nonblocking-args'

const execFileAsync = promisify(execFile)
const LSOF_TIMEOUT_MS = 3_000

/**
 * Processes of this user whose working directory is `directory` or inside it, as
 * `name (pid N)`. Best effort: empty when lsof is missing, slow, or fails.
 */
export async function describeProcessesWorkingIn(directory: string): Promise<string[]> {
  const root = await realpath(directory).catch(() => directory)
  const stdout = await execFileAsync('lsof', [...LSOF_NONBLOCKING_ARGS, '-d', 'cwd', '-Fpcn'], {
    encoding: 'utf8',
    timeout: LSOF_TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024
  }).then(
    (result) => result.stdout,
    // lsof exits 1 when it could not read some process; what it did print still counts.
    (error: { stdout?: unknown }) => (typeof error.stdout === 'string' ? error.stdout : '')
  )
  const holders: string[] = []
  let pid = ''
  let command = ''
  for (const line of stdout.split('\n')) {
    const value = line.slice(1)
    if (line.startsWith('p')) {
      pid = value
      command = ''
    } else if (line.startsWith('c')) {
      command = value
    } else if (line.startsWith('n') && (value === root || value.startsWith(`${root}/`))) {
      holders.push(`${command || 'process'} (pid ${pid})`)
    }
  }
  return holders
}
