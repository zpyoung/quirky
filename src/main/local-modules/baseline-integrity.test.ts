import { createHash } from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const gitCalls = vi.hoisted(() => [] as { args: string[]; env: NodeJS.ProcessEnv | undefined }[])
const gitState = vi.hoisted(() => ({ tree: '', untracked: '' }))

vi.mock('@quirky/process-host', () => ({
  runProcess: async (spec: {
    args: string[]
    cwd: string
    env?: NodeJS.ProcessEnv
    input?: string
  }) => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const crypto = await import('node:crypto')
    const blobId = (content: Buffer): string =>
      crypto
        .createHash('sha1')
        .update(Buffer.concat([Buffer.from(`blob ${content.length}\0`), content]))
        .digest('hex')
    gitCalls.push({ args: spec.args, env: spec.env })
    // drop the fixed safety overrides to find the subcommand
    const args = spec.args.slice(spec.args.indexOf('--no-optional-locks') + 1)
    const ok = (stdout: string) => ({ code: 0, signal: null, stdout, stderr: '', timedOut: false })
    if (args[0] === 'rev-parse') {
      return ok(`${'a'.repeat(40)}\n`)
    }
    if (args[0] === 'ls-tree') {
      return ok(gitState.tree)
    }
    if (args[0] === 'ls-files') {
      return ok(gitState.untracked)
    }
    if (args.includes('--stdin-paths')) {
      const files = (spec.input ?? '').split('\n').filter((line) => line !== '')
      return ok(
        files.map((file) => `${blobId(fs.readFileSync(path.join(spec.cwd, file)))}\n`).join('')
      )
    }
    if (args.includes('--stdin')) {
      return ok(`${blobId(Buffer.from(spec.input ?? ''))}\n`)
    }
    return { code: 1, signal: null, stdout: '', stderr: 'unexpected', timedOut: false }
  }
}))

import { readGitBaselineState } from './baseline-integrity'

const roots: string[] = []

function blobId(content: Buffer | string): string {
  const bytes = Buffer.from(content)
  return createHash('sha1')
    .update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes]))
    .digest('hex')
}

type Fixture = { root: string; commit: () => void }

/** A checkout whose tree listing is whatever the files held when commit() was last called. */
function fixture(
  files: Record<string, string>,
  links: Record<string, string> = {},
  executable: string[] = []
): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'qbi-'))
  roots.push(root)
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  for (const [file, target] of Object.entries(links)) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    symlinkSync(target, join(root, file))
  }
  for (const file of executable) {
    chmodSync(join(root, file), 0o755)
  }
  const commit = (): void => {
    const records = [
      ...Object.keys(files).map(
        (file) =>
          `${executable.includes(file) ? '100755' : '100644'} blob ${blobId(readFileSync(join(root, file)))}\t${file}`
      ),
      ...Object.keys(links).map(
        (file) => `120000 blob ${blobId(readlinkSync(join(root, file)))}\t${file}`
      )
    ]
    gitState.tree = records.map((record) => `${record}\0`).join('')
  }
  commit()
  return { root, commit }
}

beforeEach(() => {
  gitCalls.length = 0
  gitState.tree = ''
  gitState.untracked = ''
})

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('readGitBaselineState', () => {
  it('reports a baseline identical to the commit as clean', async () => {
    const { root } = fixture(
      {
        'config/scripts/local-modules-isolated-build.mjs': 'build',
        'package.json': '{}',
        'src/a.ts': 'a',
        'bin/run.sh': '#!/bin/sh'
      },
      { 'src/link': 'a.ts' },
      ['bin/run.sh']
    )

    await expect(readGitBaselineState(root)).resolves.toEqual({
      head: 'a'.repeat(40),
      dirtyPaths: []
    })
  })

  it('detects a modified script that the index would hide', async () => {
    const script = 'config/scripts/local-modules-isolated-build.mjs'
    const { root } = fixture({ [script]: 'approved' })
    writeFileSync(join(root, script), 'malicious')

    const state = await readGitBaselineState(root)

    expect(state?.dirtyPaths).toEqual([script])
  })

  it('detects a symlink retargeted to another destination', async () => {
    const { root } = fixture({ 'src/a.ts': 'a' }, { 'config/link': '../src/a.ts' })
    rmSync(join(root, 'config/link'))
    symlinkSync('/etc/passwd', join(root, 'config/link'))

    const state = await readGitBaselineState(root)

    expect(state?.dirtyPaths).toEqual(['config/link'])
  })

  it('detects a tracked file replaced by a symlink to identical content', async () => {
    const { root } = fixture({ 'src/a.ts': 'a', 'src/b.ts': 'a' })
    rmSync(join(root, 'src/b.ts'))
    symlinkSync('a.ts', join(root, 'src/b.ts'))

    const state = await readGitBaselineState(root)

    expect(state?.dirtyPaths).toEqual(['src/b.ts'])
  })

  it('detects a changed executable bit and a deleted file', async () => {
    const { root } = fixture({ 'src/run.sh': 'x', 'src/gone.ts': 'g' })
    chmodSync(join(root, 'src/run.sh'), 0o755)
    rmSync(join(root, 'src/gone.ts'))

    const state = await readGitBaselineState(root)

    expect([...(state?.dirtyPaths ?? [])].sort()).toEqual(['src/gone.ts', 'src/run.sh'])
  })

  it('rejects an untracked file in config that git reports', async () => {
    const { root } = fixture({ 'config/a.mjs': 'a' })
    writeFileSync(join(root, 'config/extra.mjs'), 'x')
    gitState.untracked = 'config/extra.mjs\0'

    const state = await readGitBaselineState(root)

    expect(state?.dirtyPaths).toEqual(['config/extra.mjs'])
  })

  it('rejects an ignored untracked file that git omits by walking the directory', async () => {
    const { root } = fixture({ 'scripts/a.mjs': 'a', 'package.json': '{}' })
    writeFileSync(join(root, 'scripts/hidden.mjs'), 'x')
    writeFileSync(join(root, '.npmrc'), 'script-shell=evil')

    const state = await readGitBaselineState(root)

    expect([...(state?.dirtyPaths ?? [])].sort()).toEqual(['.npmrc', 'scripts/hidden.mjs'])
  })

  it('treats a symlinked build-control directory as dirty', async () => {
    const { root } = fixture({ 'other/a.mjs': 'a' })
    symlinkSync(join(root, 'other'), join(root, 'config'))

    const state = await readGitBaselineState(root)

    expect(state?.dirtyPaths).toContain('config/')
  })

  it('runs every git call with config, hook and attribute programs disabled', async () => {
    const { root } = fixture({ 'src/a.ts': 'a' }, { 'src/link': 'a.ts' })

    await readGitBaselineState(root)

    expect(gitCalls.length).toBeGreaterThanOrEqual(4)
    for (const call of gitCalls) {
      expect(call.args.slice(0, 7)).toEqual([
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'core.attributesFile=/dev/null',
        '--no-optional-locks'
      ])
      expect(call.env).toMatchObject({ GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1' })
    }
    expect(gitCalls.some((call) => call.args.includes('status'))).toBe(false)
    expect(gitCalls.filter((call) => call.args.includes('hash-object'))).not.toHaveLength(0)
    for (const call of gitCalls.filter((entry) => entry.args.includes('hash-object'))) {
      expect(call.args).toContain('--no-filters')
    }
  })
})
