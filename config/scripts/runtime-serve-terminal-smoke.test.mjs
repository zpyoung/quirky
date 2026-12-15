import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { resolveCli } from './runtime-serve-terminal-smoke.mjs'
import { currentTarget } from './server-build-target.mjs'
import {
  QUIRKYD_CLI_ENTRY_FILENAME,
  QUIRKYD_NODE_RUNTIME_MARKER_FILENAME,
  quirkydNodeRuntimeRelativePath
} from '../../src/shared/quirkyd-artifacts.ts'

const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function checkout() {
  const root = mkdtempSync(join(tmpdir(), 'quirky-smoke-cli-'))
  roots.push(root)
  const emitted = join(root, 'out', 'cli', 'index.js')
  mkdirSync(dirname(emitted), { recursive: true })
  writeFileSync(emitted, '')
  return root
}

it('uses the published slot’s CLI and Node even when the checkout pins another version', () => {
  const root = checkout()
  const directory = join(root, 'out', 'quirkyd')
  const bundled = join(directory, QUIRKYD_CLI_ENTRY_FILENAME)
  mkdirSync(dirname(bundled), { recursive: true })
  writeFileSync(bundled, '')
  const digest = 'b'.repeat(64)
  const marker = join(directory, QUIRKYD_NODE_RUNTIME_MARKER_FILENAME)
  writeFileSync(marker, `${digest}\n`)
  expect(resolveCli('quirkyd', root)).toEqual({
    command: join(directory, ...quirkydNodeRuntimeRelativePath(currentTarget(), digest)),
    prefix: [bundled]
  })
  writeFileSync(marker, '../another-slot')
  expect(() => resolveCli('quirkyd', root)).toThrow('Invalid Node runtime digest')
})

it('fails if the packaged CLI is missing instead of using a stale desktop CLI', () => {
  expect(() => resolveCli('quirkyd', checkout())).toThrow('Missing packaged Quirkyd CLI')
})

it('retains the built desktop CLI for the Electron smoke', () => {
  const root = checkout()
  expect(resolveCli('electron', root)).toEqual({
    command: process.execPath,
    prefix: [join(root, 'out', 'cli', 'index.js')]
  })
})
