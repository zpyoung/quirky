import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { shouldRunDarwinUnits } from './pr-darwin-unit-scope.mjs'

let root

function git(...args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

function commit(files) {
  for (const [file, contents] of Object.entries(files)) {
    const path = join(root, file)
    if (contents === null) {
      rmSync(path)
    } else {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, contents)
    }
  }
  git('add', '--all')
  git(
    '-c',
    'user.name=test',
    '-c',
    'user.email=test@example.test',
    'commit',
    '-qm',
    'fixture',
    '--no-gpg-sign'
  )
  return git('rev-parse', 'HEAD').trim()
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'quirky-darwin-unit-scope-'))
  git('init', '-q')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const ordinaryTest = 'src/main/format-report.test.ts'
const renderer = 'src/renderer/src/components/editor/SearchBadge.tsx'

it('keeps Darwin off when only ordinary tests, renderer presentation and docs change', () => {
  const base = commit({
    [ordinaryTest]: 'it("formats reports", format)',
    [renderer]: 'export const text = "Show"'
  })
  commit({
    [ordinaryTest]: 'it("formats summaries", format)',
    [renderer]: 'export const text = "Hide"',
    'README.md': 'Changes'
  })
  expect(shouldRunDarwinUnits(root, base, 'workflow_dispatch')).toBe(false)
})

it.each([
  ['adds a platform gate', 'it("formats", format)', 'it.runIf(isMac)("formats", format)'],
  ['removes a Darwin case', 'it.skipIf(process.platform !== "darwin")("formats", format)', null],
  [
    'removes only the platform guard',
    'it.skipIf(process.platform !== "darwin")("formats", format)',
    'it("formats", format)'
  ]
])('keeps Darwin on when a test %s', (_case, before, after) => {
  const base = commit({ [ordinaryTest]: before })
  commit({ [ordinaryTest]: after })
  expect(shouldRunDarwinUnits(root, base, 'workflow_dispatch')).toBe(true)
})

it.each([
  'src/main/host/verify-installed-app.ts',
  'src/shared/profile-state.ts',
  'src/renderer/src/runtime/bridge-window.ts',
  'src/renderer/src/components/editor/platform.wasm',
  'config/vitest.config.ts',
  'config/scripts/vitest-dom-setup.ts',
  'pnpm-lock.yaml'
])('retains Darwin coverage for %s alongside an ordinary renderer edit', (file) => {
  const base = commit({ [renderer]: 'export const text = "Show"' })
  commit({ [renderer]: 'export const text = "Hide"', [file]: 'new input' })
  expect(shouldRunDarwinUnits(root, base, 'workflow_dispatch')).toBe(true)
})

it('keeps Darwin when an ordinary-looking test path becomes a symlink', () => {
  const base = commit({ [ordinaryTest]: 'it("formats", format)' })
  const link = 'src/main/reexported.test.ts'
  symlinkSync('format-report.test.ts', join(root, link))
  commit({})
  expect(shouldRunDarwinUnits(root, base, 'workflow_dispatch')).toBe(true)
})

it('keeps Darwin when a searched blob cannot be read', () => {
  const base = commit({ [ordinaryTest]: 'it("formats reports", format)' })
  commit({ [ordinaryTest]: 'it("formats summaries", format)' })
  expect(shouldRunDarwinUnits(root, base, 'workflow_dispatch')).toBe(false)
  const blob = git('rev-parse', `HEAD:${ordinaryTest}`).trim()
  rmSync(join(root, '.git/objects', blob.slice(0, 2), blob.slice(2)))
  expect(shouldRunDarwinUnits(root, base, 'workflow_dispatch')).toBe(true)
})

it('keeps Darwin instead of searching a large change', () => {
  const base = commit({ [ordinaryTest]: 'it("formats", format)' })
  commit(
    Object.fromEntries(
      Array.from({ length: 51 }, (_, index) => [
        `src/renderer/src/components/Badge${index}.tsx`,
        'export const text = "Show"'
      ])
    )
  )
  expect(shouldRunDarwinUnits(root, base, 'workflow_dispatch')).toBe(true)
})

it('keeps Darwin without a usable base or nonempty diff', () => {
  const base = commit({ [ordinaryTest]: 'it("formats", format)' })
  expect(shouldRunDarwinUnits(root, base, 'workflow_dispatch')).toBe(true)
  expect(shouldRunDarwinUnits(root, 'f'.repeat(40), 'workflow_dispatch')).toBe(true)
})
