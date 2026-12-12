import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const runner = fileURLToPath(new URL('check-explicit-files.mjs', import.meta.url))
const dependencies = fileURLToPath(new URL('../../node_modules', import.meta.url))

function fixture(t, overrides = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'quirky-explicit-check-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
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
  const run = (mode, ...args) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [runner, mode, ...args], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        OXLINT_TSGOLINT_PATH: path.join(root, 'wrong-lint-backend'),
        ...overrides
      }
    })
    return { status, output: stdout + stderr }
  }
  return Object.assign(run, { write })
}

test('checks the named changed file using project aliases and reports no unrelated errors', (t) => {
  const check = fixture(t)
  const { status, output } = check('typecheck', '--', 'src/changed.ts')
  assert.equal(status, 1, output)
  assert.match(output, /TS2322/)
  assert.match(output, /changed\.ts/)
  assert.doesNotMatch(output, /TS2307|unselected\.ts|wrong-lint-backend/)
})

test('passes a clean named file beside a genuinely unrelated erroneous sibling', (t) => {
  const check = fixture(t)
  check.write(
    'src/changed.ts',
    'import { name } from "@fixture/model"\nexport const value: string = name\n'
  )
  const { status, output } = check('typecheck', '--', 'src/changed.ts')
  assert.equal(status, 0, output)
  assert.doesNotMatch(output, /unselected\.ts|TS2322/)
})

test('filters a complete diagnostic from an imported dependency by exact file', (t) => {
  const check = fixture(t)
  check.write('src/wrap/src/changed.ts', 'export const bad: string = 1\n')
  check.write(
    'src/changed.ts',
    'import { bad } from "./wrap/src/changed"\nexport const value: string = bad\n'
  )
  const { status, output } = check('typecheck', '--', 'src/changed.ts')
  assert.equal(status, 0, output)
  assert.doesNotMatch(output, /wrap\/src\/changed\.ts|TS2322/)
})

test('loads ambient declarations for a clean named file without checking unrelated files', (t) => {
  const check = fixture(t)
  check.write(
    'src/asset.d.ts',
    "declare module '*.woff2' {\n  const url: string\n  export default url\n}\n"
  )
  check.write('src/asset.woff2', '')
  check.write(
    'src/changed.ts',
    "import url from './asset.woff2'\nexport const value: string = url\n"
  )
  const { status, output } = check('typecheck', '--', 'src/changed.ts')
  assert.equal(status, 0, output)
  assert.doesNotMatch(output, /TS2307|unselected\.ts/)
})

test('fails on global and malformed config diagnostics instead of filtering them away', (t) => {
  const globalCheck = fixture(t)
  globalCheck.write(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: {
        strict: true,
        types: ['quirky-missing-type-fixture'],
        paths: { '@fixture/*': ['./src/*'] }
      },
      include: ['src/**/*.ts']
    })
  )
  const globalResult = globalCheck('typecheck', '--', 'src/changed.ts')
  assert.equal(globalResult.status, 1, globalResult.output)
  assert.match(globalResult.output, /TS2688/)

  const malformed = fixture(t)
  malformed.write('tsconfig.json', '{ not json\n')
  const malformedResult = malformed('typecheck', '--', 'src/changed.ts')
  assert.equal(malformedResult.status, 1, malformedResult.output)
  assert.match(malformedResult.output, /tsconfig\.json/)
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

function projectFixture(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'quirky-explicit-projects-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' })
  git('init', '--quiet')
  write('package.json', '{}')
  write(
    'tsconfig.json',
    JSON.stringify({
      files: [],
      references: [
        { path: './config/tsconfig.node.json' },
        { path: './config/tsconfig.tc.web.json' }
      ],
      compilerOptions: { strict: true, lib: ['ESNext'], types: [] }
    })
  )
  write(
    'config/tsconfig.node.json',
    JSON.stringify({
      compilerOptions: {
        strict: true,
        lib: ['ESNext'],
        types: [],
        target: 'ES2022',
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        skipLibCheck: true
      },
      include: ['../src/main/**/*.ts']
    })
  )
  write(
    'config/tsconfig.tc.web.json',
    JSON.stringify({
      compilerOptions: {
        strict: false,
        lib: ['ESNext', 'DOM'],
        types: [],
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'Bundler',
        skipLibCheck: true
      },
      include: ['../src/renderer/**/*.ts']
    })
  )
  write('src/main/implicit.ts', 'export const f = (x: number) => x\n')
  write('src/main/dom.ts', 'export const t = "x"\n')
  write('src/main/dom.js', 'export const t = "x"\n')
  write('src/relay/dom.ts', 'export const t = "x"\n')
  write('src/renderer/implicit.ts', 'export const f = (x: number) => x\n')
  write('src/renderer/dom.ts', 'export const t = "x"\n')
  write('src/renderer/dom.js', 'export const t = "x"\n')
  git('add', 'package.json', 'tsconfig.json', 'config', 'src')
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
  write('src/main/implicit.ts', 'export const f = (x) => x\n')
  write('src/main/dom.ts', 'export const t: string = document.title\n')
  write('src/main/dom.js', 'export const t = document.title\n')
  write('src/relay/dom.ts', 'export const t: string = document.title\n')
  write('src/renderer/implicit.ts', 'export const f = (x) => x\n')
  write('src/renderer/dom.ts', 'export const t: string = document.title\n')
  write('src/renderer/dom.js', 'export const t = document.title\n')
  return (mode, ...args) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [runner, mode, ...args], {
      cwd: root,
      encoding: 'utf8',
      env: process.env
    })
    return { status, output: stdout + stderr }
  }
}

test('routes typecheck to the owning project instead of the nearest solution tsconfig', (t) => {
  const check = projectFixture(t)
  const main = check('typecheck', '--', 'src/main/implicit.ts')
  assert.equal(main.status, 1, main.output)
  assert.match(main.output, /TS7006/)
  const mainDom = check('typecheck', '--', 'src/main/dom.ts')
  assert.equal(mainDom.status, 1, mainDom.output)
  assert.match(mainDom.output, /TS2304|document/)
  const renderer = check('typecheck', '--', 'src/renderer/implicit.ts', 'src/renderer/dom.ts')
  assert.equal(renderer.status, 0, renderer.output)
  const relay = check('typecheck', '--', 'src/relay/dom.ts')
  assert.equal(relay.status, 1, relay.output)
  assert.match(relay.output, /TS2304|document/)
})

test('routes JavaScript typecheck to the owning project, not the nearest solution tsconfig', (t) => {
  const check = projectFixture(t)
  const main = check('typecheck', '--', 'src/main/dom.js')
  assert.equal(main.status, 1, main.output)
  assert.match(main.output, /TS2304|document/)
  const renderer = check('typecheck', '--', 'src/renderer/dom.js')
  assert.equal(renderer.status, 0, renderer.output)
})

test('bounds a stalled check instead of hanging or passing', (t) => {
  const check = fixture(t, { QUIRKY_EXPLICIT_CHECK_TIMEOUT_MS: '1' })
  const lint = check('lint', 'src/changed.ts')
  assert.equal(lint.status, 1, lint.output)
  assert.match(lint.output, /timed out after 1 ms/)
  assert.match(lint.output, /changed\.ts/)
  const type = check('typecheck', '--', 'src/changed.ts')
  assert.equal(type.status, 1, type.output)
  assert.match(type.output, /timed out after 1 ms/)
  assert.match(type.output, /src\/changed\.ts/)
})

test('keeps pnpm from installing before the named checks', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const workspace = readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8')
  assert.match(workspace, /^verifyDepsBeforeRun:\s*false\s*$/m)
  const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
  assert.equal(manifest.scripts['lint:files'], 'node config/scripts/check-explicit-files.mjs lint')
  assert.equal(
    manifest.scripts['typecheck:files'],
    'node config/scripts/check-explicit-files.mjs typecheck'
  )
})
