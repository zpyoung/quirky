import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const runner = fileURLToPath(new URL('check-explicit-files.mjs', import.meta.url))
const dependencies = fileURLToPath(new URL('../../node_modules', import.meta.url))

function fixture(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'quirky-explicit-check-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const write = (file, text) => writeFileSync(path.join(root, file), text)
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' })
  git('init', '--quiet')
  write('package.json', '{}')
  write(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: { strict: true, types: [], paths: { '@fixture/*': ['./src/*'] } },
      include: ['src/**/*.ts']
    })
  )
  mkdirSync(path.join(root, 'src'))
  write('src/model.ts', 'export const name = "Quirky"\n')
  write('src/changed.ts', 'export const value = 1\n')
  git('add', 'package.json', 'tsconfig.json', 'src')
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.com',
    'commit',
    '--quiet',
    '--no-gpg-sign',
    '-m',
    'fixture'
  )
  symlinkSync(dependencies, path.join(root, 'node_modules'), 'dir')
  write(
    'src/changed.ts',
    'import { name } from "@fixture/model"\nexport const value: number = name\n'
  )
  write('src/unselected.ts', 'export const unselected: boolean = "wrong"\n')
  return (mode, ...args) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [runner, mode, ...args], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, OXLINT_TSGOLINT_PATH: path.join(root, 'wrong-lint-backend') }
    })
    return { status, output: stdout + stderr }
  }
}

test('checks the named changed file using project aliases and reports no unrelated errors', (t) => {
  const check = fixture(t)
  const { status, output } = check('typecheck', '--', 'src/changed.ts')
  assert.equal(status, 1, output)
  assert.match(output, /TS2322/)
  assert.match(output, /changed\.ts/)
  assert.doesNotMatch(output, /TS2307|unselected\.ts|wrong-lint-backend/)
})

test('rejects broad scopes and unchanged files instead of running an unlocked check', (t) => {
  const check = fixture(t)
  for (const input of [
    [],
    ['src'],
    ['src/*.ts'],
    ['src/model.ts'],
    ['--type-aware', 'src/changed.ts']
  ]) {
    const { status, output } = check('lint', ...input)
    assert.equal(status, 1, output)
    assert.match(output, /explicit changed files|directly named changed source file/)
  }
  const { status, output } = check('lint', 'src/changed.ts')
  assert.equal(status, 0, output)
})
