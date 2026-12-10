import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runProcessSync } from '@quirky/process-host'
import { afterEach, expect, it } from 'vitest'
import { countTestTypeErrors } from './check-e2e-typecheck-ratchet.mjs'
import { runE2eTypecheck } from './run-e2e-typecheck.mjs'

const directories = []
const diagnostic = 'tests/entry.ts(1,1): error TS2322: Type error.\n'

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
    runE2eTypecheck({ root: fixture(), execute: () => ({ code, stdout: diagnostic }) })
  ).toEqual({
    code,
    output: diagnostic
  })
})

it.each([
  { code: 1, stdout: '', stderr: 'failed to start' },
  {
    code: 1,
    stdout: "error TS5058: The specified path does not exist: 'config/tsconfig.e2e.json'.\n"
  },
  { code: 2, stdout: 'config/tsconfig.e2e.json(1,1): error TS1005: Malformed config.\n' },
  { code: 2, stdout: `${diagnostic}error TS2688: Cannot find type definition file for 'node'.\n` },
  { code: null, stdout: diagnostic, signal: 'SIGKILL' },
  { code: 0, stdout: diagnostic, timedOut: true },
  { code: 1, stdout: diagnostic, outputTruncated: true },
  { code: 99, stdout: diagnostic },
  { code: null, stdout: diagnostic }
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
