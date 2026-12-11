import { runProcess } from '@quirky/process-host'
import { realpath } from 'node:fs/promises'
import { LSOF_NONBLOCKING_ARGS } from '../shared/lsof-nonblocking-args'

const LSOF_TIMEOUT_MS = 3_000

/**
 * Processes of this user whose working directory is `directory` or inside it, as
 * `name (pid N)`. Best effort: empty when lsof is missing, slow, or fails.
 */
export async function describeProcessesWorkingIn(directory: string): Promise<string[]> {
  const root = await realpath(directory).catch(() => directory)
  // lsof may report a nonzero exit while still listing readable processes.
  const stdout = await runProcess({
    program: 'lsof',
    args: [...LSOF_NONBLOCKING_ARGS, '-d', 'cwd', '-Fpcn'],
    timeoutMs: LSOF_TIMEOUT_MS,
    maxOutputBytes: 8 * 1024 * 1024,
    killOnOutputLimit: true
  }).then(
    (result) => result.stdout,
    () => ''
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
