import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { listDarwinUnitFiles } from './pr-darwin-unit-scope.mjs'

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

it('finds Darwin-only cases from both revisions without selecting unrelated platform cases', () => {
  const baseOnly = 'src/main/legacy platform.test.ts'
  const sourceOnly = 'src/main/new-platform.test.ts'
  const base = commit({
    [baseOnly]: `describe.skipIf(process.platform !== 'darwin')('legacy', run)`,
    'src/main/linux.test.ts': `it.runIf(process.platform === 'linux')('linux', run)`,
    'src/main/non-platform.test.ts': `it('formats darwin logs', run)`,
    'src/main/mac-skipped.test.ts': `it.skipIf(process.platform === 'darwin')('not mac', run)`,
    'src/main/platform.ts': `export const name = 'darwin'`
  })
  const source = commit({
    [baseOnly]: null,
    [sourceOnly]: `it.runIf( process.platform === "darwin" )('new', run)`
  })
  expect(listDarwinUnitFiles(root, [base, source])).toEqual([baseOnly, sourceOnly])
  expect(listDarwinUnitFiles(root, [source])).toEqual([sourceOnly])
})

it('distinguishes no Darwin suites from an unreadable tree', () => {
  const source = commit({ 'src/main/test.test.ts': `it('ordinary', run)` })
  expect(listDarwinUnitFiles(root, [source])).toEqual([])
  expect(() => listDarwinUnitFiles(root, ['f'.repeat(40), source])).toThrow()
})
