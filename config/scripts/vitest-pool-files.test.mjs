import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { unitPlanDigest } from './ci-unit-plan-evidence.mjs'
import { findVitestPoolFiles } from './vitest-pool-files.mjs'
import { ordinaryVitestPoolFiles, readPlannedVitestPoolFiles } from './vitest-pool-plan.mjs'

const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function checkout(sources) {
  const root = mkdtempSync(join(tmpdir(), 'quirky-vitest-pool-files-'))
  roots.push(root)
  for (const [file, source] of Object.entries(sources)) {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, source)
  }
  return root
}

const first = 'src/first.test.ts'
const second = 'src/second.test.ts'
const fixtures = 'src/model/fixtures.ts'
const model = 'src/model/lowercase.ts'
const vitest = "import { describe, expect, it } from 'vitest'\n"
const statelessModel =
  'export const lowercase = (rows: string[]) => rows.map((row) => row.toLowerCase())'
const firstTest = `${vitest}
  import { lowercase } from './model/fixtures'
  import type { MissingType } from 'external-package'
  describe('label formatting', () => {
    it.each([[['A', 'B'], ['a', 'b']], [['Z'], ['z']]])('lowercases %j', (input, output) => {
      expect(lowercase(input)).toStrictEqual(output)
    })
  })
`
const secondTest = `${vitest}
  import { lowercase } from './model/lowercase.ts'
  it('preserves empty fixtures', () => expect({ labels: lowercase([]) }.labels).toEqual([]))
`

it('admits static tests sharing a verified dependency, but not after that dependency retains state', () => {
  const root = checkout({
    [first]: firstTest,
    [second]: secondTest,
    [fixtures]: "export { lowercase } from './lowercase'",
    [model]: statelessModel
  })
  expect(findVitestPoolFiles([second, first], root)).toEqual([first, second])

  writeFileSync(
    join(root, model),
    `
    const lastResult = { value: [] }
    export function lowercase(rows: string[]) {
      const previous = lastResult.value
      lastResult.value = rows.map(row => row.toLowerCase())
      return previous
    }
  `
  )
  expect(findVitestPoolFiles([first, second], root)).toEqual([])
})

it.each([
  ['hoisted mock aliases', "import { vi as mocks } from 'vitest'; mocks.mock('./model/lowercase')"],
  ['computed environment access', 'const env = process["env"]; env.CHANGED = "yes"'],
  ['setup registration', "import { beforeEach as setup } from 'vitest'; setup(() => {})"],
  ['environment directives', '// @vitest-environment happy-dom'],
  ['direct test context', "it('uses context', ({ expect }) => expect(true).toBe(true))"],
  ['dynamic loading', "it('loads a module', async () => { await import('./model/lowercase') })"],
  ['external I/O', "import { readFileSync } from 'node:fs'; readFileSync('/tmp/quasi')"],
  ['runtime measurement', "import { performance as clock } from 'node:perf_hooks'; clock.now()"],
  ['stateful regex', 'const matcher = /a/g; matcher.test("a")'],
  [
    'an inherited mutator aliased as a reader',
    'const state = { length: 0, map: [].push }; state.map(1)'
  ],
  [
    'an inherited mutator read by destructuring',
    'const { push: map } = []; const state = { length: 0, map }; state.map(1)'
  ],
  ['unknown computed access', 'const name = "constructor"; const ctor = ({} as any)[name]'],
  [
    'shadowed ambient name',
    'function local() { const fetch = () => true; return fetch() }\nfetch("/")'
  ]
])('isolates a file with %s rather than sharing its worker', (_reason, code) => {
  const root = checkout({ [first]: `${firstTest}\n${code}`, [fixtures]: statelessModel })
  expect(findVitestPoolFiles([first], root)).toEqual([])
})

it('does not admit extensionless imports with a competing runtime resolution', () => {
  const root = checkout({
    [first]: firstTest,
    [second]: secondTest,
    [fixtures]: "export { lowercase } from './lowercase'",
    [model]: statelessModel,
    'src/model/lowercase.js': 'export const lowercase = () => { process.exitCode = 1 }'
  })
  expect(findVitestPoolFiles([first, second], root)).toEqual([second])
})

it('keeps matched Node-runtime and measurement suites out of the ordinary pool', () => {
  const nodeContract = 'src/runtime/native/worker.test.ts'
  const measurement = 'src/runtime/latency.test.ts'
  const plan = {
    mode: 'full',
    sourceSha: 'source',
    runId: '17',
    files: [first, nodeContract, measurement],
    executionFiles: [first, nodeContract, measurement],
    poolFiles: [first, nodeContract, measurement]
  }
  const bytes = JSON.stringify(plan)
  const root = checkout({ 'plan.json': bytes })
  const env = {
    CI: 'true',
    QUIRKY_BALANCE_UNIT_SHARDS: '1',
    QUIRKY_UNIT_EXPECTED_MODE: plan.mode,
    QUIRKY_SHARD_SOURCE_SHA: plan.sourceSha,
    GITHUB_RUN_ID: plan.runId,
    QUIRKY_UNIT_SELECTION_PLAN: join(root, 'plan.json'),
    QUIRKY_UNIT_SELECTION_PLAN_SHA256: unitPlanDigest(bytes)
  }
  expect(
    ordinaryVitestPoolFiles(
      readPlannedVitestPoolFiles(env),
      ['src/runtime/native/**/*.test.ts'],
      [measurement]
    )
  ).toEqual([first])
  expect(readPlannedVitestPoolFiles({ ...env, CI: '' })).toEqual([])
  expect(readPlannedVitestPoolFiles({ ...env, QUIRKY_BALANCE_UNIT_SHARDS: '' })).toEqual([])

  writeFileSync(env.QUIRKY_UNIT_SELECTION_PLAN, JSON.stringify({ ...plan, poolFiles: [second] }))
  expect(() => readPlannedVitestPoolFiles(env)).toThrow('differs from the plan published by CI')
})
