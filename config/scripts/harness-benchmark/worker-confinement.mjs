import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const SANDBOX = '/usr/bin/sandbox-exec'
const REPOSITORY = path.resolve(import.meta.dirname, '..', '..', '..')

export const confinementKind = () => (existsSync(SANDBOX) ? 'sandbox-exec' : 'none')

/** Every folder that holds a copy of the hidden checks: each checkout, and what the runner owns. */
export async function foldersToHide(runnerFolder) {
  const git = async (...args) => (await run('git', args, { cwd: REPOSITORY })).stdout.trim()
  const worktrees = (await git('worktree', 'list', '--porcelain'))
    .split('\n')
    .flatMap((line) => (line.startsWith('worktree ') ? [line.slice('worktree '.length)] : []))
  const shared = await git('rev-parse', '--path-format=absolute', '--git-common-dir')
  return [...new Set([REPOSITORY, ...worktrees, shared, runnerFolder])]
}

const folderRules = (folders) =>
  folders.map((folder) => `(subpath ${JSON.stringify(folder)})`).join(' ')

/** The last matching rule wins, so the hidden folders come after everything that allows. */
export function sandboxProfile({ hidden, writable }) {
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    `(allow file-write* ${folderRules([...writable, '/dev'])})`,
    `(deny file-read* file-write* ${folderRules(hidden)})`,
    ''
  ].join('\n')
}

const shellQuoted = (text) => `'${text.replaceAll("'", `'\\''`)}'`

/** A program that starts `binary` where it can neither read `hidden` nor write past `writable`. */
export async function writeConfinedLauncher(binary, { folder, hidden, writable }) {
  const profile = path.join(folder, 'worker.sb')
  const launcher = path.join(folder, 'start-worker')
  await writeFile(profile, sandboxProfile({ hidden, writable }))
  await writeFile(
    launcher,
    `#!/bin/sh\nexec ${SANDBOX} -f ${shellQuoted(profile)} ${shellQuoted(binary)} "$@"\n`
  )
  await chmod(launcher, 0o700)
  return launcher
}
