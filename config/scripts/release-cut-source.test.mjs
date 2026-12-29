import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { isTagBuiltFromCurrentRef } from './release-cut-source.mjs'

it('recovers a cut from its exact source or version commit, not from a later checkout', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'release-cut-source-'))
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
  try {
    git('init', '-q')
    git('config', 'user.name', 'Release Test')
    git('config', 'user.email', 'release-test@example.com')
    git('commit', '--allow-empty', '-qm', 'source')
    const source = git('rev-parse', 'HEAD')
    git('commit', '--allow-empty', '-qm', 'cut')
    const tag = 'refs/tags/v1.2.3-rc.4.zy01'
    git('tag', '-am', 'candidate', 'v1.2.3-rc.4.zy01')
    expect(isTagBuiltFromCurrentRef(tag, { cwd })).toBe(true)
    git('commit', '--allow-empty', '-qm', 'later')
    expect(isTagBuiltFromCurrentRef(tag, { cwd })).toBe(false)
    git('checkout', '--detach', source)
    expect(isTagBuiltFromCurrentRef(tag, { cwd })).toBe(true)
    expect(isTagBuiltFromCurrentRef('refs/tags/missing', { cwd })).toBe(false)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
