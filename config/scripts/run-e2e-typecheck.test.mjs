import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runProcessSync } from '@quirky/process-host'
import { afterEach, expect, it, vi } from 'vitest'
import { countTestTypeErrors, main } from './check-e2e-typecheck-ratchet.mjs'
import { collectE2eTypecheckOutput, runE2eTypecheck } from './run-e2e-typecheck.mjs'

const directories = []
const diagnostic = 'tests/entry.ts(1,1): error TS2322: Type error.\n'

/**
 * @param {object} [overrides]
 * @returns {import('@quirky/process-host/process-spec').ProcessResult}
 */
function processResult(overrides = {}) {
  return {
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
    timedOut: false,
    ...overrides
  }
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'quirky-e2e-check-'))
  directories.push(root)
  mkdirSync(join(root, 'config'))
  mkdirSync(join(root, 'tests'))
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'junction')
  writeFileSync(join(root, 'package.json'), '{"type":"commonjs"}')
  writeFileSync(
    join(root, 'config', 'tsconfig.e2e.json'),
    JSON.stringify({
      compilerOptions: {
        module: 'Node20',
        moduleResolution: 'Node16',
        target: 'ES2022',
        strict: true,
        types: []
      },
      include: ['../tests/**/*.ts']
    })
  )
  writeFileSync(join(root, 'tests', 'exports.ts'), 'export const value = 1\n')
  writeFileSync(
    join(root, 'tests', 'entry.ts'),
    "import { missing } from './exports'\nexport const value: number = 'wrong'\n"
  )
  return root
}

it.each([1, 2])('accepts a completed tsrs check with diagnostics and exit code %d', (code) => {
  expect(
    runE2eTypecheck({
      root: fixture(),
      execute: () => processResult({ code, stdout: diagnostic })
    })
  ).toEqual({
    code,
    output: diagnostic
  })
})

it.each([1, 2])('collect mode writes raw diagnostics with exit code %d for the ratchet', (code) => {
  const root = fixture()
  const outputFile = join(root, 'e2e-typecheck.txt')
  expect(
    collectE2eTypecheckOutput({
      root,
      execute: () => processResult({ code, stdout: diagnostic }),
      outputFile
    })
  ).toEqual({ code, output: diagnostic })
  expect(readFileSync(outputFile, 'utf8')).toBe(diagnostic)
})

it.each([
  {
    result: processResult({
      code: 2,
      stdout: `${diagnostic}error TS2688: Cannot find type definition file for 'node'.\n`
    }),
    file: `${diagnostic}error TS2688: Cannot find type definition file for 'node'.\n`
  },
  { result: processResult({ code: 99, stdout: diagnostic }), file: diagnostic },
  {
    result: processResult({ code: 1, stdout: diagnostic, outputTruncated: true }),
    file: diagnostic
  },
  { result: processResult({ code: 2, stdout: '' }), file: '' }
])(
  'collect mode rejects failed or incomplete runs and preserves raw output: %j',
  ({ result, file }) => {
    const root = fixture()
    const outputFile = join(root, 'e2e-typecheck.txt')
    expect(() => collectE2eTypecheckOutput({ root, execute: () => result, outputFile })).toThrow(
      'failed to run'
    )
    expect(readFileSync(outputFile, 'utf8')).toBe(file)
  }
)

it('ratchet refuses supplied compiler or config errors even at the baseline count', () => {
  const root = fixture()
  const baselineFile = join(root, 'config', 'e2e-typecheck-baseline.txt')
  writeFileSync(baselineFile, '1 tests/entry.ts\n')
  const output = `${diagnostic}error TS2688: Cannot find type definition file for 'node'.\n`
  vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    expect(main(root, undefined, output)).toBe(1)
    expect(main(root, '--prune', output)).toBe(1)
  } finally {
    vi.restoreAllMocks()
  }
  expect(readFileSync(baselineFile, 'utf8')).toBe('1 tests/entry.ts\n')
})

it.each([
  processResult({ code: 1, stdout: '', stderr: 'failed to start' }),
  processResult({
    code: 1,
    stdout: "error TS5058: The specified path does not exist: 'config/tsconfig.e2e.json'.\n"
  }),
  processResult({
    code: 2,
    stdout: 'config/tsconfig.e2e.json(1,1): error TS1005: Malformed config.\n'
  }),
  processResult({
    code: 2,
    stdout: `${diagnostic}error TS2688: Cannot find type definition file for 'node'.\n`
  }),
  processResult({ code: null, stdout: diagnostic, signal: 'SIGKILL' }),
  processResult({ code: 0, stdout: diagnostic, timedOut: true }),
  processResult({ code: 1, stdout: diagnostic, outputTruncated: true }),
  processResult({ code: 99, stdout: diagnostic }),
  processResult({ code: null, stdout: diagnostic })
])('rejects failed or incomplete checks before the ratchet can prune errors: %j', (result) => {
  expect(() =>
    runE2eTypecheck({
      root: fixture(),
      execute: () => result
    })
  ).toThrow('failed to run')
})

it('reports real plain diagnostics even with forced color and clears them after a fix', () => {
  const root = fixture()
  const result = runE2eTypecheck({
    root,
    execute: (spec) => runProcessSync({ ...spec, env: { ...process.env, FORCE_COLOR: '1' } })
  })
  expect([1, 2]).toContain(result.code)
  expect(result.output).toMatch(/^tests\/entry\.ts\(1,\d+\): error TS2305:/m)
  expect(result.output).toMatch(/^tests\/entry\.ts\(2,\d+\): error TS2322:/m)
  expect(countTestTypeErrors(result.output)).toEqual(new Map([['tests/entry.ts', 2]]))
  writeFileSync(join(root, 'tests', 'entry.ts'), "export { value } from './exports'\n")
  expect(runE2eTypecheck({ root }).code).toBe(0)
})
