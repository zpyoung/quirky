import { execFile } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { chmod, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { isInside } from './worker-environment.mjs'

const run = promisify(execFile)
const SANDBOX = '/usr/bin/sandbox-exec'
const REPOSITORY = path.resolve(import.meta.dirname, '..', '..', '..')
const PACKAGES = `${path.sep}node_modules${path.sep}`

export const confinementKind = () => (existsSync(SANDBOX) ? 'sandbox-exec' : 'none')

/** Every checkout of this repository that Git knows of, because each holds the hidden checks. */
export async function repositoryFolders() {
  const git = async (...args) => (await run('git', args, { cwd: REPOSITORY })).stdout.trim()
  const worktrees = (await git('worktree', 'list', '--porcelain'))
    .split('\n')
    .flatMap((line) => (line.startsWith('worktree ') ? [line.slice('worktree '.length)] : []))
  const shared = await git('rev-parse', '--path-format=absolute', '--git-common-dir')
  return [...new Set([REPOSITORY, ...worktrees, shared])]
}

/** Where a person's files are, including other clones, disks and temporary files. */
const personalFolders = () => [
  ...new Set([
    realpathSync(homedir()),
    realpathSync(tmpdir()),
    '/Users',
    '/Volumes',
    '/private/tmp'
  ])
]

/** What a program needs to read to start: its own folder, or the packages it is installed among. */
export function programFolder(binary) {
  const packages = binary.indexOf(PACKAGES)
  const folder =
    packages === -1 ? path.dirname(binary) : binary.slice(0, packages + PACKAGES.length - 1)
  // A program right in the home folder must not open up everything next to it
  return isInside(folder, realpathSync(homedir())) ? binary : folder
}

const folderRules = (folders) =>
  folders.map((folder) => `(subpath ${JSON.stringify(folder)})`).join(' ')

/**
 * The last matching rule wins. Personal folders keep their metadata readable, because programs look
 * for files above their working folder and expect to hear that there are none.
 *
 * @param {object} rules
 * @param {string[]} rules.hidden Out of reach, even inside a readable folder.
 * @param {string[]} rules.readable The exceptions among the personal folders.
 * @param {string[]} rules.writable The only places that can be written. Also readable.
 * @param {string} [rules.onlyProgram] Allows starting nothing else, and no network.
 */
export function sandboxProfile({ hidden, readable, writable, onlyProgram }) {
  return [
    '(version 1)',
    '(allow default)',
    ...(onlyProgram
      ? [
          '(deny network*)',
          '(deny process-exec*)',
          `(allow process-exec* (literal ${JSON.stringify(onlyProgram)}))`
        ]
      : []),
    '(deny file-write*)',
    `(allow file-write* ${folderRules([...writable, '/dev'])})`,
    `(deny file-read-data ${folderRules(personalFolders())})`,
    `(allow file-read-data ${folderRules([...writable, ...readable])})`,
    `(deny file-read* file-write* ${folderRules(hidden)})`,
    ''
  ].join('\n')
}

/** The command and arguments that run `command` inside a sandbox with these rules. */
export const confinedCommand = ([command, ...args], rules) => [
  SANDBOX,
  '-p',
  sandboxProfile(rules),
  command,
  ...args
]

const shellQuoted = (text) => `'${text.replaceAll("'", `'\\''`)}'`

/** A program that starts `binary` inside a sandbox with these rules. */
export async function writeConfinedLauncher(binary, { folder, ...rules }) {
  const profile = path.join(folder, 'worker.sb')
  const launcher = path.join(folder, 'start-worker')
  await writeFile(profile, sandboxProfile(rules))
  await writeFile(
    launcher,
    `#!/bin/sh\nexec ${SANDBOX} -f ${shellQuoted(profile)} ${shellQuoted(binary)} "$@"\n`
  )
  await chmod(launcher, 0o700)
  return launcher
}
