import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_QUIRKY_YAML_BYTES } from '../shared/quirky-yaml-file-limit'
import { inspectWorkspaceHooks } from './workspace-hook-inspection'

let repoPath = ''

beforeEach(() => {
  repoPath = mkdtempSync(join(tmpdir(), 'quirky-hook-inspection-'))
})

afterEach(() => {
  rmSync(repoPath, { recursive: true, force: true })
})

describe('inspectWorkspaceHooks', () => {
  it('reports a repo with no config as having no hooks', async () => {
    await expect(inspectWorkspaceHooks(repoPath)).resolves.toEqual({
      status: 'ok',
      hasHooks: false,
      hooks: null,
      mayNeedUpdate: false
    })
  })

  it('parses a quirky.yaml', async () => {
    writeFileSync(join(repoPath, 'quirky.yaml'), 'scripts:\n  setup: pnpm install\n')

    const result = await inspectWorkspaceHooks(repoPath)

    expect(result.hasHooks).toBe(true)
    expect(result.hooks?.scripts?.setup).toBe('pnpm install')
    expect(result.mayNeedUpdate).toBe(false)
  })

  it('falls back to a legacy orca.yaml', async () => {
    writeFileSync(join(repoPath, 'orca.yaml'), 'scripts:\n  setup: make\n')

    expect((await inspectWorkspaceHooks(repoPath)).hooks?.scripts?.setup).toBe('make')
  })

  it('suggests an update when the file only has keys this version does not know', async () => {
    writeFileSync(join(repoPath, 'quirky.yaml'), 'futureFeature:\n  enabled: true\n')

    const result = await inspectWorkspaceHooks(repoPath)

    expect(result).toMatchObject({ hasHooks: true, hooks: null, mayNeedUpdate: true })
  })

  it('reads a file that only lists checks as one it knows', async () => {
    writeFileSync(join(repoPath, 'quirky.yaml'), 'checks:\n  - id: unit\n')

    const result = await inspectWorkspaceHooks(repoPath)

    expect(result).toMatchObject({ hooks: { scripts: {} }, mayNeedUpdate: false })
  })

  it('still reports an oversized file as present without reading it all', async () => {
    writeFileSync(join(repoPath, 'quirky.yaml'), `# ${'x'.repeat(MAX_QUIRKY_YAML_BYTES)}\n`)

    await expect(inspectWorkspaceHooks(repoPath)).resolves.toMatchObject({
      hasHooks: true,
      hooks: null,
      mayNeedUpdate: false
    })
  })
})
