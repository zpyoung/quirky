// The one extension a delegated task's program loads. Pi starts with no tools; this turns on the
// granted ones and refuses a path outside what the task was given, links included. A program that
// can't load it exits, so nothing ever runs without it.

import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { readDelegatedTaskGrant } from '../../../shared/delegation/delegated-task'
import type { AgentSessionPeerOf } from '../../../shared/consult/consult-peer-record'
import { assertParentContainedInRoot } from '../checkpoints/git-checkpoint-file-identity'

type GuardPolicy = {
  root: string
  /** Relative to `root`; none allows everything in it. */
  paths: readonly string[]
  tools: readonly string[]
  budgetMicros: number
}

const GUARD_CODE = String.raw`
import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

const PATH_TOOLS = ['read', 'grep', 'find', 'ls', 'edit', 'write']
const WRITES = ['edit', 'write']

/** Where a path really leads, for one that isn't there yet too; null when a link leads nowhere. */
function real(path) {
  const missing = []
  for (let at = path; ; at = dirname(at)) {
    try {
      return join(realpathSync(at), ...missing)
    } catch {
      if (lstatSync(at, { throwIfNoEntry: false }) || dirname(at) === at) {
        return null
      }
      missing.unshift(basename(at))
    }
  }
}

function within(parent, path) {
  const from = relative(parent, path)
  return from === '' || (from !== '..' && !from.startsWith('..' + sep) && !isAbsolute(from))
}

function refusal(event) {
  if (!policy.tools.includes(event.toolName) || !PATH_TOOLS.includes(event.toolName)) {
    return 'This task has only these tools: ' + policy.tools.join(', ') + '.'
  }
  const { path: given = '.' } = event.input
  if (typeof given !== 'string') {
    return 'The path must be text.'
  }
  // Pi reads a path this way too: a leading @ is dropped and odd spaces become plain ones.
  const path = given.replace(/^@/, '').replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
  const root = realpathSync(policy.root)
  const target = path.startsWith('~') ? null : real(resolve(root, path || '.'))
  const allowed = (policy.paths.length === 0 ? ['.'] : policy.paths)
    .map((each) => real(resolve(root, each)))
    .filter((each) => each !== null && within(root, each))
  if (target === null || !allowed.some((each) => within(each, target))) {
    return (
      'This task may use only ' +
      (policy.paths.length === 0 ? 'files in its workspace' : policy.paths.join(', ')) +
      '. Name what you could not look at in your answer.'
    )
  }
  if (
    WRITES.includes(event.toolName) &&
    relative(root, target).toLowerCase().split(sep).includes('.git')
  ) {
    return "This task can't change Git's own files."
  }
  // What was checked is what Pi opens.
  event.input.path = target
  return null
}

function isPastBudget({ sessionManager }) {
  const usd = sessionManager
    .getEntries()
    .reduce((sum, entry) => sum + ((entry.message ?? entry).usage?.cost?.total ?? 0), 0)
  return Math.round(usd * 1_000_000) > policy.budgetMicros
}

export default function delegatedTaskGuard(pi) {
  pi.on('session_start', () => pi.setActiveTools(policy.tools))
  // Quirky reads the cost a moment later and stops the task; until then nothing more is paid for.
  pi.on('context', (_event, ctx) => {
    if (!isPastBudget(ctx) || ctx.signal?.aborted) {
      return
    }
    if (!ctx.signal) {
      ctx.abort()
      return
    }
    return new Promise((resolve) => {
      ctx.signal.addEventListener('abort', () => resolve(undefined), { once: true })
    })
  })
  // A summary is one more reply to pay for.
  pi.on('session_before_compact', (_event, ctx) =>
    isPastBudget(ctx) ? { cancel: true } : undefined
  )
  pi.on('tool_call', (event) => {
    const reason = refusal(event)
    return reason === null ? undefined : { block: true, reason }
  })
}
`

/** The first granted path that is not in `root`, or that a link leads out of it. */
export async function pathOutside(
  root: string,
  paths: readonly string[]
): Promise<string | undefined> {
  for (const path of paths) {
    try {
      // the folder of an entry in it is the path itself
      await assertParentContainedInRoot(root, join(resolve(root, path), 'entry'))
    } catch {
      return path
    }
  }
  return undefined
}

/** Writes the guard of one task and answers where it is. */
export async function writeDelegatedTaskGuard(
  folder: string,
  policy: GuardPolicy
): Promise<string> {
  const file = guardFile(folder)
  await writeFile(file, `const policy = ${JSON.stringify(policy)}\n${GUARD_CODE}`, { mode: 0o600 })
  return file
}

const guardFile = (folder: string): string => join(folder, 'guard.mjs')

export function delegatedTasksFolder(stateDirectory: string): string {
  return join(stateDirectory, 'delegated-tasks')
}

/** Where a delegated task keeps its guard and its copy of the files. */
export function delegatedTaskFolder(
  stateDirectory: string,
  { delegationId, taskId }: { delegationId: string; taskId: string }
): string {
  return join(delegatedTasksFolder(stateDirectory), delegationId, taskId)
}

/** How a delegated task's program starts; null for any other chat. Throws for one that is over, or
 *  whose grant this build can't read: neither may run as an ordinary chat. */
export function delegatedTaskLaunch(
  peerOf: AgentSessionPeerOf | undefined,
  stateDirectory: string | undefined
): { directory: string | null; args: readonly string[] } | null {
  if (peerOf?.task === undefined) {
    return null
  }
  const grant = readDelegatedTaskGrant(peerOf.task)
  if (!grant || !stateDirectory || peerOf.retiredAt !== null) {
    throw new Error('This delegated task is over.')
  }
  return {
    directory: grant.directory,
    args: [
      '--no-extensions',
      '--no-mcp',
      '--no-skills',
      '--no-prompt-templates',
      '--no-builtin-tools',
      '-e',
      guardFile(delegatedTaskFolder(stateDirectory, grant))
    ]
  }
}
