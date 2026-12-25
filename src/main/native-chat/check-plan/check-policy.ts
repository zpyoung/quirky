// The `checks:` list of a repository's quirky.yaml: which checks a change needs, and the only place
// each one may run. A command that isn't written there is never a check.

import { createHash } from 'node:crypto'
import { z } from 'zod'
import { globToRegExp } from '../../../shared/fork-loops/loop-progress'
import { readQuirkyYamlRecord } from '../../../shared/quirky-yaml-record'
import { commandWords } from './command-words'

export const FILES_PLACEHOLDER = '{files}'
const MAX_CHECKS = 64

const glob = z.string().min(1).max(256)
const checkSchema = z
  .strictObject({
    id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
    title: z.string().trim().min(1).max(120),
    kind: z.enum(['diagnostics', 'tests', 'ui', 'mobile', 'migration', 'performance']),
    /** The changes that need this check. */
    paths: z.array(glob).min(1).max(64),
    /** A local command the agent may run; `{files}` stands for the changed files. */
    run: z.string().min(1).max(500).optional(),
    /** Names of the CI checks that run it; `*` matches any text. */
    ci: z.array(z.string().min(1).max(200)).min(1).max(16).optional(),
    /** Why the repository doesn't run it. */
    skip: z.string().trim().min(1).max(200).optional(),
    /** Files that define the check. A chat that changed one can't also take its result. */
    config: z.array(glob).max(64).default([]),
    /** The exit code `run` ends with when another check holds its lock. */
    busyExit: z.number().int().min(1).max(255).optional()
  })
  .refine(
    ({ run, ci, skip }) => [run, ci, skip].filter((way) => way !== undefined).length <= 1,
    'use only one of run, ci and skip'
  )
  .refine(({ run }) => {
    const words = run === undefined ? [] : commandWords(run)
    return words?.every((word) => word === FILES_PLACEHOLDER || !word.includes(FILES_PLACEHOLDER))
  }, 'run must be one plain command, with {files} as a word of its own')
export type PolicyCheck = z.infer<typeof checkSchema>

export type CheckPolicy = {
  digest: string
  checks: PolicyCheck[]
  /** Something in the list couldn't be read, so checks may be missing from it. */
  incomplete: boolean
}

export function digestOf(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

/** Null when the file has no `checks:`. An entry that can't be read is dropped and reported. */
export function readCheckPolicy(yaml: string): CheckPolicy | null {
  const root = readQuirkyYamlRecord(yaml)
  // An unreadable file that mentions checks must not look like a repository without any.
  if (!root) {
    return /^checks:/m.test(yaml) ? { digest: digestOf(yaml), checks: [], incomplete: true } : null
  }
  const listed = root.checks
  if (listed === undefined || listed === null) {
    return null
  }
  const entries = Array.isArray(listed) ? listed : []
  const checks = new Map<string, PolicyCheck>()
  let incomplete = !Array.isArray(listed) || entries.length > MAX_CHECKS
  for (const entry of entries.slice(0, MAX_CHECKS)) {
    const read = checkSchema.safeParse(entry)
    if (read.success && !checks.has(read.data.id)) {
      checks.set(read.data.id, read.data)
    } else {
      incomplete = true
    }
  }
  return { digest: digestOf(listed), checks: [...checks.values()], incomplete }
}

const matchers = new Map<string, RegExp>()

export function matchesAnyGlob(path: string, globs: readonly string[]): boolean {
  return globs.some((pattern) => {
    let matcher = matchers.get(pattern)
    if (!matcher) {
      matcher = globToRegExp(pattern)
      if (matchers.size >= 512) {
        matchers.clear()
      }
      matchers.set(pattern, matcher)
    }
    return matcher.test(path)
  })
}

/** The list the chat started with stays in force, so an agent can't lower its own bar. */
export function policyInForce(startText: string | null, text: string | null) {
  const started = startText === null ? null : readCheckPolicy(startText)
  const current = text === null ? null : readCheckPolicy(text)
  return {
    policy: started ?? current,
    current,
    changed: started?.digest !== current?.digest
  }
}
