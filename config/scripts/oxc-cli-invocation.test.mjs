import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { resolveOxcCliInvocation } from './oxc-cli-invocation.mjs'
import { resolveOxlintInvocation } from './oxlint-cli-invocation.mjs'

const repoRoot = path.resolve(import.meta.dirname, '..', '..')

for (const { name, resolveInvocation } of [
  { name: 'oxfmt', resolveInvocation: () => resolveOxcCliInvocation('oxfmt', 'oxfmt', repoRoot) },
  { name: 'oxlint', resolveInvocation: () => resolveOxlintInvocation(repoRoot) }
]) {
  describe(`${name} CLI invocation`, () => {
    it('runs under this process node without a batch shim', () => {
      const { command, prefixArgs } = resolveInvocation()
      expect(command).toBe(process.execPath)
      expect(prefixArgs).toHaveLength(1)
      expect(prefixArgs[0]).not.toMatch(/\.(cmd|bat)$/i)
      expect(existsSync(prefixArgs[0])).toBe(true)
    })

    it('launches the installed CLI without a shell', () => {
      const { command, prefixArgs } = resolveInvocation()
      const result = spawnSync(command, [...prefixArgs, '--help'], {
        cwd: repoRoot,
        encoding: 'utf8',
        shell: false,
        windowsHide: true
      })
      expect(result.error).toBeUndefined()
      expect(result.status).toBe(0)
      expect(result.stdout).toContain(name)
    })
  })
}

it('uses the pinned backend for type-aware configs despite inherited Go overrides', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'quirky-oxlint-backend-'))
  try {
    writeFileSync(path.join(cwd, 'fixture.ts'), 'export async function read() { await 1 }\n')
    writeFileSync(
      path.join(cwd, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { target: 'es2022', types: [] } })
    )
    writeFileSync(
      path.join(cwd, '.oxlintrc.json'),
      JSON.stringify({
        options: { typeAware: true },
        categories: { correctness: 'off' },
        rules: { 'typescript/await-thenable': 'error' }
      })
    )
    const { command, prefixArgs, env } = resolveOxlintInvocation(path.join(repoRoot, 'config'), {
      ...process.env,
      OXLINT_TSGOLINT_PATH: path.join(cwd, 'missing-backend'),
      OXLINT_TSGOLINT_TRACE: path.join(cwd, 'go-trace.out')
    })
    const result = spawnSync(command, [...prefixArgs, '--format', 'json', 'fixture.ts'], {
      cwd,
      env,
      encoding: 'utf8'
    })
    expect(result.error).toBeUndefined()
    expect(result.status, result.stderr).toBe(1)
    expect(JSON.parse(result.stdout).diagnostics).toContainEqual(
      expect.objectContaining({ code: expect.stringContaining('(await-thenable)') })
    )
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

it('names the package and bin it could not find', () => {
  expect(() => resolveOxcCliInvocation('oxfmt', 'nope', repoRoot)).toThrow(
    'oxfmt package.json declares no "nope" bin entry.'
  )
})
