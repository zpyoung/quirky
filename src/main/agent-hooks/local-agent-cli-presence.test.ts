import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ManagedAgentHookTarget } from '../../shared/managed-agent-hook-targets'
import { detectLocalManagedAgentCliPresence } from './local-agent-cli-presence'

const codexTarget: ManagedAgentHookTarget = {
  agent: 'codex',
  tuiAgent: 'codex',
  executableCandidates: ['codex']
}

const claudeTarget: ManagedAgentHookTarget = {
  agent: 'claude',
  tuiAgent: 'claude',
  executableCandidates: ['claude']
}

describe('detectLocalManagedAgentCliPresence', () => {
  let tmpDir: string | null = null

  afterEach(() => {
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true })
      tmpDir = null
    }
  })

  it('scans a deduped PATH once for all agent candidates', async () => {
    const probe = vi.fn(async (filePath: string) => filePath.endsWith('/bin/codex'))
    const result = await detectLocalManagedAgentCliPresence(
      [codexTarget, claudeTarget],
      { agentCmdOverrides: {} },
      {
        pathEnv: ['/bin', '/bin', '/usr/bin'].join(':'),
        fileProbe: { isExecutableFile: probe }
      }
    )

    expect(result.codex?.state).toBe('found')
    expect(result.codex).toEqual({ state: 'found', executablePath: '/bin/codex' })
    expect(result.claude?.state).toBe('missing')
    expect(probe.mock.calls.map(([filePath]) => filePath)).toEqual([
      '/bin/codex',
      '/bin/claude',
      '/usr/bin/claude'
    ])
  })

  it('uses executable override paths as positive evidence', async () => {
    const probe = vi.fn(async (filePath: string) => filePath === '/custom/bin/codex')
    const result = await detectLocalManagedAgentCliPresence(
      [codexTarget],
      { agentCmdOverrides: { codex: '/custom/bin/codex --profile work' } },
      {
        pathEnv: '',
        fileProbe: { isExecutableFile: probe }
      }
    )

    expect(result.codex?.state).toBe('found')
    expect(result.codex).toEqual({ state: 'found', executablePath: '/custom/bin/codex' })
    expect(probe).toHaveBeenCalledWith('/custom/bin/codex')
  })

  it('expands home-relative override paths', async () => {
    const probe = vi.fn(async (filePath: string) => filePath === '/home/quirky/bin/codex')
    const result = await detectLocalManagedAgentCliPresence(
      [codexTarget],
      { agentCmdOverrides: { codex: '~/bin/codex --profile work' } },
      {
        pathEnv: '',
        fileProbe: { isExecutableFile: probe },
        homeDir: '/home/quirky'
      }
    )

    expect(result.codex?.state).toBe('found')
    expect(probe).toHaveBeenCalledWith('/home/quirky/bin/codex')
  })

  it('reports relative override paths as unknown', async () => {
    const probe = vi.fn(async () => true)
    const result = await detectLocalManagedAgentCliPresence(
      [codexTarget],
      { agentCmdOverrides: { codex: 'bin/codex --profile work' } },
      {
        pathEnv: '',
        fileProbe: { isExecutableFile: probe }
      }
    )

    expect(result.codex).toEqual({ state: 'unknown' })
    expect(probe).not.toHaveBeenCalled()
  })

  it('warns and uses the inherited PATH when shell hydration throws', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const result = await detectLocalManagedAgentCliPresence(
        [codexTarget],
        { agentCmdOverrides: {} },
        {
          pathEnv: '',
          fileProbe: { isExecutableFile: vi.fn(async () => false) },
          shouldHydrateShellPath: true,
          hydratePath: vi.fn(async () => {
            throw new Error('shell unavailable')
          })
        }
      )

      expect(result.codex?.state).toBe('missing')
      expect(warning).toHaveBeenCalledWith(
        '[agent-hooks] Shell PATH hydration failed; using inherited PATH:',
        expect.objectContaining({ message: 'shell unavailable' })
      )
    } finally {
      warning.mockRestore()
    }
  })

  it.runIf(true)('accepts executable symlinks and rejects broken symlinks', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'quirky-cli-presence-'))
    const binDir = join(tmpDir, 'bin')
    mkdirSync(binDir)
    const targetPath = join(tmpDir, 'codex-real')
    writeFileSync(targetPath, '#!/bin/sh\n')
    chmodSync(targetPath, 0o755)
    symlinkSync(targetPath, join(binDir, 'codex'))
    symlinkSync(join(tmpDir, 'missing'), join(binDir, 'claude'))

    const result = await detectLocalManagedAgentCliPresence(
      [codexTarget, claudeTarget],
      { agentCmdOverrides: {} },
      { pathEnv: binDir }
    )

    expect(result.codex?.state).toBe('found')
    expect(result.claude?.state).toBe('missing')
  })
})
