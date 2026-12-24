#!/usr/bin/env node
/**
 * Advisory report on who already owns the behavior a plan or diff changes. It reads commits only,
 * writes nothing and never blocks: every report exits 0.
 *
 *   node config/scripts/ownership-review.mjs [--base <rev>] [--head <rev>] [--plan <file.json>]
 *
 * The map comes from the base revision, so a diff can't approve its own exception.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { lookupOwnership, ownershipEvidencePaths } from '../../src/packages/plugin-sdk/ownership.js'
import { isDirectInvocation } from './script-entry-detection.mjs'

const MAP_PATH = 'src/packages/plugin-sdk/ownership-map.json'
const UNPLANNED = 'unplanned'
const MAX_GIT_OUTPUT = 64 * 1024 * 1024

function git(cwd, ...args) {
  return execFileSync('git', ['--literal-pathspecs', ...args], {
    cwd,
    maxBuffer: MAX_GIT_OUTPUT,
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

function commitOf(cwd, revision) {
  return git(cwd, 'rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`)
    .toString()
    .trim()
}

function readCommitted(cwd, commit, path) {
  return git(cwd, 'ls-tree', '--full-tree', commit, '--', path).length === 0
    ? null
    : git(cwd, 'cat-file', 'blob', `${commit}:${path}`)
}

function digestsAt(cwd, commit, paths) {
  return Object.fromEntries(
    paths.map((path) => {
      const content = readCommitted(cwd, commit, path)
      return [path, content && createHash('sha256').update(content).digest('hex')]
    })
  )
}

function changedPaths(cwd, base, head) {
  // Without rename detection a rename lists both of its paths.
  return git(cwd, 'diff', '--no-renames', '--name-only', '-z', base, head)
    .toString()
    .split('\0')
    .filter(Boolean)
}

/** Returns null when the base revision has no map. */
export function reviewOwnership({ cwd, base, head = null, plan = [] }) {
  const headCommit = head === null ? null : commitOf(cwd, head)
  const baseCommit =
    headCommit === null
      ? commitOf(cwd, base)
      : git(cwd, 'merge-base', commitOf(cwd, base), headCommit).toString().trim()
  const mapSource = readCommitted(cwd, baseCommit, MAP_PATH)
  if (mapSource === null) {
    return null
  }
  const map = JSON.parse(mapSource.toString())
  const { project, member } = map.scope
  const evidence = ownershipEvidencePaths(map)
  const files = digestsAt(cwd, baseCommit, evidence)
  const planned = new Set(plan.flatMap(({ paths }) => paths))
  const changed = headCommit === null ? [] : changedPaths(cwd, baseCommit, headCommit)
  const unplanned = changed.filter((path) => !planned.has(path))
  const input = { kind: 'git-worktree', base: null, head: baseCommit, changes: 'clean' }
  const answer = lookupOwnership(
    {
      version: 1,
      project,
      member,
      input,
      changes: [
        ...plan,
        ...(unplanned.length === 0
          ? []
          : [
              { id: UNPLANNED, behavior: null, paths: unplanned, contracts: [], newMechanism: null }
            ])
      ]
    },
    {
      map,
      // Whoever runs this can already read every commit it reports on.
      grant: { id: 'local-checkout', revision: baseCommit, project, members: [member] },
      snapshot: { input, files }
    }
  )
  return { answer, unplanned, remap: evidence.filter((path) => changed.includes(path)) }
}

const RELATION_TEXT = {
  writer: 'edits the existing writer',
  consumer: 'uses the existing writer',
  competing: 'would be a second writer',
  sanctioned: 'is covered by an approved exception',
  unverified: 'cannot be checked'
}
const STATUS_TEXT = {
  stale: 'The mapping is out of date. Read the code, then review the mapping again.',
  ambiguous: 'The behavior name fits more than one owner. Use a mechanism ID.',
  unmapped: 'No reviewed mapping covers this. That is not an approval.',
  new: 'Declared as new behavior. A person must accept the reason.'
}

function describeMechanism({ id, behavior, authority, readers, reviewRule, freshness }) {
  const { modules, provider } = authority
  return [
    `${id}: ${behavior}`,
    ...modules.map(({ path, declares }) => `  writer: ${path} (${declares.join(', ')})`),
    ...(provider
      ? [`  contract: ${provider.plugin} ${provider.operations.join(', ')} @${provider.version}`]
      : []),
    ...readers.map(({ domain, paths }) => `  consumer: ${domain} (${paths.join(', ')})`),
    `  ${reviewRule.id}: ${reviewRule.text}`,
    ...freshness.reasons.map(({ code, path }) => `  ${code}: ${path}`)
  ]
}

export function formatOwnershipReview(review) {
  if (review === null) {
    return 'No ownership map at the base revision. Continue as usual.'
  }
  const { answer, unplanned, remap } = review
  if (answer.status !== 'answered') {
    return `Ownership unknown: ${answer.reason ?? answer.status}. Continue as usual.`
  }
  const listed = new Set(
    answer.mechanisms.flatMap(({ authority, readers }) => [
      ...authority.modules.map(({ path }) => path),
      ...readers.flatMap(({ paths }) => paths)
    ])
  )
  return [
    ...answer.changes.flatMap(({ id, status, matches }) => [
      `${id}: ${status}`,
      ...(status in STATUS_TEXT ? [`  ${STATUS_TEXT[status]}`] : []),
      ...matches.map(
        ({ mechanism, relation, reasons, exception }) =>
          `  ${RELATION_TEXT[relation]}: ${[mechanism, ...reasons, ...(exception ? [`${exception.id} (${exception.state})`] : [])].join(', ')}`
      )
    ]),
    ...unplanned.map(
      (path) => `Not in the plan${listed.has(path) ? '' : ', no mapping covers it'}: ${path}`
    ),
    ...answer.mechanisms.flatMap(describeMechanism),
    ...remap.map((path) => `Review the mapping again after this lands: ${path}`)
  ].join('\n')
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  const { values } = parseArgs({
    options: {
      base: { type: 'string', default: 'origin/main' },
      head: { type: 'string' },
      plan: { type: 'string' }
    }
  })
  const plan = values.plan === undefined ? [] : JSON.parse(readFileSync(values.plan, 'utf8'))
  console.log(
    formatOwnershipReview(
      reviewOwnership({ cwd: process.cwd(), base: values.base, head: values.head, plan })
    )
  )
}
