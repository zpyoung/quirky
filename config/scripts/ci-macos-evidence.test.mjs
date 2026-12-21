import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { measure } from './ci-macos-evidence.mjs'

const HOUR = 60 * 60 * 1000
const NOW = Date.parse('2026-01-02T12:00:00Z')
const BASE_SHA = 'b'.repeat(40)
const MOVED_BASE_SHA = 'c'.repeat(40)
const EARLIER = { runId: 500, headSha: '1'.repeat(40), testedSha: '2'.repeat(40), now: NOW - HOUR }
const LATER = { runId: 600, headSha: '3'.repeat(40), testedSha: '4'.repeat(40), now: NOW }

const file = (digit, mode = '100644') => [mode, digit.repeat(40)]
const TREE = {
  'docs/STYLEGUIDE.md': file('5'),
  'pnpm-lock.yaml': file('8'),
  'resources/darwin/bin/quirky': file('9', '100755'),
  'src/main/updater.mac-install.test.ts': file('a'),
  'src/main/updater.ts': file('c')
}
const TOOL_OUTPUT = {
  node: 'v24.11.1\n',
  pnpm: '10.24.0\n',
  swift: 'Apple Swift version 6.1.2\nTarget: arm64-apple-macosx15.0\n',
  xcodebuild: 'Xcode 16.4\nBuild version 16F6\n'
}
const SW_VERS = { '-productVersion': '15.5\n', '-buildVersion': '24F74\n' }

let root
let measurements

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ci-macos-evidence-'))
  measurements = 0
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function simulate({ tree, checkedOut, tools }) {
  return async (command, args) => {
    if (command === 'git' && args.includes('rev-parse')) {
      return Buffer.from(`${checkedOut}\n`)
    }
    if (command === 'git' && args.includes('ls-tree')) {
      const entries = Object.entries(tree)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([path, [mode, oid]]) => `${mode} blob ${oid}\t${path}\0`)
      return Buffer.from(entries.join(''))
    }
    if (command === 'sw_vers') {
      return Buffer.from(SW_VERS[args[0]])
    }
    if (command in tools) {
      return Buffer.from(tools[command])
    }
    throw new Error(`Unexpected command: ${command} ${args.join(' ')}`)
  }
}

async function measureRun(
  revision,
  {
    tree = TREE,
    baseSha = BASE_SHA,
    checkedOut = revision.testedSha,
    tools = {},
    env = {},
    prior = null,
    priorPath
  } = {}
) {
  const dir = join(root, String(measurements++), 'ci-macos-evidence')
  const summary = { addRaw: () => summary, write: async () => summary }
  const result = await measure({
    context: {
      eventName: 'pull_request',
      sha: revision.testedSha,
      workflow: 'macOS updater regression tests',
      runId: revision.runId,
      repo: { owner: 'owner', repo: 'repo' },
      payload: {
        pull_request: { number: 42, head: { sha: revision.headSha }, base: { sha: baseSha } }
      }
    },
    core: { summary },
    job: 'updater',
    jobName: 'updater',
    dir,
    prior,
    priorPath,
    env: {
      GITHUB_RUN_ATTEMPT: '1',
      RUNNER_ARCH: 'ARM64',
      ImageOS: 'macos15',
      ImageVersion: '20261215.0001.1',
      ...env
    },
    now: revision.now,
    run: simulate({ tree, checkedOut, tools: { ...TOOL_OUTPUT, ...tools } })
  })
  return { result, path: join(dir, 'evidence.json') }
}

async function recordEarlier(options, revision = EARLIER) {
  const { result, path } = await measureRun(revision, options)
  const prior = {
    artifactId: 900,
    runId: revision.runId,
    attempt: 1,
    headSha: revision.headSha,
    completedAt: new Date(revision.now).toISOString()
  }
  return { result, prior, priorPath: path }
}

async function compare(earlier, options) {
  const { prior, priorPath } = earlier
  const { result } = await measureRun(LATER, { prior, priorPath, ...options })
  return result
}

describe('macOS job evidence', () => {
  it('records an executed measurement that has nothing to reuse', async () => {
    const { result, path } = await measureRun(EARLIER)

    expect(result).toMatchObject({
      candidate: false,
      executed: true,
      headSha: EARLIER.headSha,
      testedSha: EARLIER.testedSha,
      digest: expect.any(String),
      reason: expect.any(String)
    })
    await expect(readFile(path, 'utf8').then(JSON.parse)).resolves.toBeTypeOf('object')
  })

  it('matches across rewritten commits and a moved base when only docs markdown changed', async () => {
    const earlier = await recordEarlier()

    const result = await compare(earlier, {
      baseSha: MOVED_BASE_SHA,
      tree: {
        ...TREE,
        'docs/STYLEGUIDE.md': file('d'),
        'docs/reference/added.md': file('e')
      }
    })

    expect(result).toMatchObject({
      candidate: true,
      executed: true,
      digest: earlier.result.digest,
      headSha: LATER.headSha,
      testedSha: LATER.testedSha
    })
  })

  const { 'src/main/updater.ts': source, ...withoutSource } = TREE
  const { 'src/main/updater.mac-install.test.ts': _deleted, ...withoutTest } = TREE

  it.each([
    ['a source edit', { tree: { ...TREE, 'src/main/updater.ts': file('f') } }],
    ['a dropped executable bit', { tree: { ...TREE, 'resources/darwin/bin/quirky': file('9') } }],
    ['a rename', { tree: { ...withoutSource, 'src/main/updater-install.ts': source } }],
    ['a deletion', { tree: withoutTest }],
    ['a lockfile edit', { tree: { ...TREE, 'pnpm-lock.yaml': file('f') } }],
    [
      'a moved base that brings in a tracked file',
      { baseSha: MOVED_BASE_SHA, tree: { ...TREE, 'src/main/incoming.ts': file('f') } }
    ],
    ['a new runner image', { env: { ImageVersion: '20261220.0002.1' } }],
    ['another runner architecture', { env: { RUNNER_ARCH: 'X64' } }],
    ['a new Xcode', { tools: { xcodebuild: 'Xcode 26.0\nBuild version 17A324\n' } }]
  ])('does not match after %s', async (_change, options) => {
    const result = await compare(await recordEarlier(), options)

    expect(result.candidate).toBe(false)
  })

  it.each([
    ['is missing', (path) => rm(path)],
    ['is not JSON', (path) => writeFile(path, '{')],
    [
      'has an altered digest',
      async (path, { digest }) => {
        const text = await readFile(path, 'utf8')
        await writeFile(path, text.replaceAll(digest, '0'.repeat(digest.length)))
      }
    ],
    [
      'says the tests never ran',
      async (path) => {
        const evidence = JSON.parse(await readFile(path, 'utf8'))
        await writeFile(path, JSON.stringify({ ...evidence, executed: false }))
      }
    ]
  ])('rejects prior evidence that %s', async (_fault, damage) => {
    const earlier = await recordEarlier()
    await damage(earlier.priorPath, earlier.result)

    const result = await compare(earlier)

    expect(result.candidate).toBe(false)
  })

  it('rejects evidence recorded for a different pull request head', async () => {
    const earlier = await recordEarlier()

    const result = await compare(earlier, {
      prior: { ...earlier.prior, headSha: '9'.repeat(40) }
    })

    expect(result.candidate).toBe(false)
  })

  it('rejects evidence older than 24 hours', async () => {
    const earlier = await recordEarlier(undefined, { ...EARLIER, now: NOW - 24 * HOUR - 1 })

    const result = await compare(earlier)

    expect(result.candidate).toBe(false)
  })

  it('fails closed when the checkout is not the tested commit', async () => {
    const { prior, priorPath } = await recordEarlier()

    const { result } = await measureRun(LATER, { prior, priorPath, checkedOut: '9'.repeat(40) })

    expect(result.candidate).toBe(false)
  })

  it.each(['ImageOS', 'ImageVersion'])('fails closed when %s is unknown', async (variable) => {
    const env = { [variable]: undefined }
    // both runs lack it, so the two would otherwise look identical
    const earlier = await recordEarlier({ env })

    const result = await compare(earlier, { env })

    expect(result.candidate).toBe(false)
  })
})
