import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { QUIRKY_OWNERSHIP_MAP } from '../../src/packages/plugin-sdk/ownership.js'
import { formatOwnershipReview, reviewOwnership } from './ownership-review.mjs'

const MAP_PATH = 'src/packages/plugin-sdk/ownership-map.json'
const OWNER = 'plugins/pipelines/src/engine/run-store.ts'
const RETRY = 'plugins/issues/src/workflows/launch-retry.ts'
const tempDirs = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const contentOf = (file) => `// ${file}\n`

function mapWith(exceptions = []) {
  return {
    ...QUIRKY_OWNERSHIP_MAP,
    mechanisms: QUIRKY_OWNERSHIP_MAP.mechanisms.map((mechanism) => ({
      ...mechanism,
      authority: {
        ...mechanism.authority,
        modules: mechanism.authority.modules.map((module) => ({
          ...module,
          digest: createHash('sha256').update(contentOf(module.path)).digest('hex')
        }))
      },
      exceptions: mechanism.id === 'pipelines.launch-receipt' ? exceptions : []
    }))
  }
}

function makeRepository() {
  const root = mkdtempSync(path.join(tmpdir(), 'quirky-ownership-review-'))
  tempDirs.push(root)
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  const write = (file, content) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), content)
  }
  const commit = (message) => {
    git('add', '-A')
    git('commit', '--quiet', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  git('init', '--quiet')
  git('config', 'user.email', 'ownership-review-test@example.com')
  git('config', 'user.name', 'Ownership Review Test')
  for (const { authority } of QUIRKY_OWNERSHIP_MAP.mechanisms) {
    for (const module of authority.modules) {
      write(module.path, contentOf(module.path))
    }
  }
  return { root, write, commit }
}

const retry = {
  id: 'issues-retry',
  behavior: 'lost-launch-recovery',
  paths: [RETRY],
  contracts: [],
  newMechanism: null
}

describe('ownership review', () => {
  it('judges a diff by the map before it, not by an exception the diff adds', () => {
    const { root, write, commit } = makeRepository()
    write(MAP_PATH, JSON.stringify(mapWith()))
    const base = commit('base')
    write(RETRY, 'retry')
    write('plugins/issues/src/workflows/workflow-launch-reconcile.ts', 'calls the retry')
    write('plugins/issues/src/second-retry.ts', 'not in the plan')
    write(
      MAP_PATH,
      JSON.stringify(
        mapWith([
          {
            id: 'exception:own-retry',
            paths: [RETRY],
            rationale: 'Approved by its own author.',
            approvedBy: 'author',
            sourceRevision: base,
            mechanismRevision: 1
          }
        ])
      )
    )
    const head = commit('retry')

    const review = reviewOwnership({ cwd: root, base, head, plan: [retry] })
    expect(review).toMatchObject({
      answer: {
        changes: [
          {
            id: 'issues-retry',
            matches: [{ mechanism: 'pipelines.launch-receipt', relation: 'competing' }]
          },
          {
            id: 'unplanned',
            matches: [
              { mechanism: 'issues.reviewed-launch', relation: 'writer' },
              { mechanism: 'pipelines.launch-receipt', relation: 'consumer' }
            ]
          }
        ]
      },
      remap: ['plugins/issues/src/workflows/workflow-launch-reconcile.ts']
    })
    const report = formatOwnershipReview(review).split('\n')
    expect(report).toContain(
      'Not in the plan, no mapping covers it: plugins/issues/src/second-retry.ts'
    )
    expect(report).toContain(
      'Not in the plan: plugins/issues/src/workflows/workflow-launch-reconcile.ts'
    )
  })

  it('goes stale on the revision that renamed the owner and recovers on the one before', () => {
    const { root, write, commit } = makeRepository()
    write(MAP_PATH, JSON.stringify(mapWith()))
    const before = commit('base')
    renameSync(path.join(root, OWNER), path.join(root, 'plugins/pipelines/src/engine/receipts.ts'))
    const after = commit('rename')
    const plan = [{ ...retry, id: 'receipt', paths: [OWNER] }]

    expect(reviewOwnership({ cwd: root, base: after, plan }).answer).toMatchObject({
      changes: [{ status: 'stale', matches: [{ relation: 'unverified' }] }],
      mechanisms: [
        { freshness: { state: 'stale', reasons: [{ code: 'evidence_missing', path: OWNER }] } }
      ]
    })
    expect(reviewOwnership({ cwd: root, base: before, plan }).answer).toMatchObject({
      changes: [{ status: 'mapped', matches: [{ relation: 'writer' }] }]
    })
    expect(reviewOwnership({ cwd: root, base: before, head: after })).toMatchObject({
      answer: { changes: [{ id: 'unplanned', matches: [{ relation: 'writer' }] }] },
      remap: [OWNER]
    })
  })

  it('stands aside when the base revision has no map', () => {
    const { root, commit } = makeRepository()
    const base = commit('base')

    expect(formatOwnershipReview(reviewOwnership({ cwd: root, base, plan: [retry] }))).toBe(
      'No ownership map at the base revision. Continue as usual.'
    )
  })
})
