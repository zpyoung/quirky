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
import { join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Os from 'node:os'
import type { AgentTrustPreset } from './agent-trust-presets'
import { workspaceTrustWritten } from './workspace-trust-test-fixtures'
import { runProcess } from '@quirky/process-host'

const state = vi.hoisted(() => ({ home: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return { ...actual, homedir: () => state.home }
})

import {
  AGENT_TRUST_INHERITS_FROM_A_HOME,
  applyWorkspaceTrustOnThisHost,
  type WorkspaceTrustHost
} from './execution-host-workspace-trust'

const PRESETS: readonly AgentTrustPreset[] = [
  'claude',
  'codex',
  'cursor',
  'copilot',
  'qoder',
  'antigravity'
]
// Why these three: each accepts trust from any ancestor folder, so trust on a home covers it all.
const INHERITING_PRESETS: readonly AgentTrustPreset[] = ['claude', 'copilot', 'qoder']
const EXACT_OR_SELF_LIMITING_PRESETS: readonly AgentTrustPreset[] = [
  'codex',
  'cursor',
  'antigravity'
]

let root: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'quirky-host-trust-')))
  state.home = join(root, 'home', 'me')
  mkdirSync(state.home, { recursive: true })
  writeFileSync(join(state.home, '.claude.json'), '{}')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function thisHost(overrides: Partial<WorkspaceTrustHost> = {}): () => WorkspaceTrustHost {
  return () => ({
    homes: [state.home],
    agentHome: state.home,
    claudeConfig: () => ({ configFile: join(state.home, '.claude.json') }),
    codexConfigFiles: () => [join(state.home, '.codex', 'config.toml')],
    deadlineMs: 1_500,
    ...overrides
  })
}

function trustWritten(preset: AgentTrustPreset): boolean {
  return workspaceTrustWritten(state.home, preset)
}

async function git(cwd: string, args: string[]): Promise<void> {
  const result = await runProcess({ program: 'git', args, cwd, timeoutMs: 15_000 })
  if (result.code !== 0) {
    throw new Error(result.stderr)
  }
}

async function createRepository(path: string): Promise<void> {
  mkdirSync(path, { recursive: true })
  await git(path, ['init', '--quiet'])
  await git(path, [
    '-c',
    'user.name=Quirky Test',
    '-c',
    'user.email=quirky@example.invalid',
    'commit',
    '--allow-empty',
    '--quiet',
    '-m',
    'fixture'
  ])
}

async function linkWorktree(mainCheckout: string, worktree: string): Promise<void> {
  await git(mainCheckout, ['worktree', 'add', '--quiet', '--detach', worktree])
}

describe('applyWorkspaceTrustOnThisHost', () => {
  it.each(PRESETS)('writes %s trust for an ordinary project folder', async (preset) => {
    const workspace = join(root, 'projects', 'app')
    mkdirSync(workspace, { recursive: true })
    await applyWorkspaceTrustOnThisHost(preset, workspace, thisHost())
    expect(trustWritten(preset)).toBe(true)
  })

  const tooBroad: [string, () => { workspace: string; homes?: string[] }][] = [
    ['the home', () => ({ workspace: state.home })],
    ['a folder containing the home', () => ({ workspace: join(root, 'home') })],
    ['a filesystem root', () => ({ workspace: '/' })],
    [
      'a symlink to the home',
      () => {
        symlinkSync(state.home, join(root, 'home-link'), 'junction')
        return { workspace: join(root, 'home-link') }
      }
    ],
    [
      // Why a missing segment: realpath fails there, and join() would collapse the `..` itself.
      'a missing path that resolves to the home through ..',
      () => ({ workspace: [state.home, 'missing', '..'].join(sep) })
    ],
    [
      'the home, when the host names it through a symlink',
      () => {
        symlinkSync(state.home, join(root, 'home-link'), 'junction')
        return { workspace: state.home, homes: [join(root, 'home-link')] }
      }
    ]
  ]
  describe.each(tooBroad)('for %s', (_label, arrange) => {
    it.each(INHERITING_PRESETS)('writes no %s trust', async (preset) => {
      const { workspace, homes } = arrange()
      await applyWorkspaceTrustOnThisHost(
        preset,
        workspace,
        thisHost(homes ? { homes } : undefined)
      )
      expect(trustWritten(preset)).toBe(false)
    })
  })

  it('guards exactly the agents that inherit trust from a home', () => {
    expect(PRESETS.filter((preset) => AGENT_TRUST_INHERITS_FROM_A_HOME[preset])).toEqual(
      INHERITING_PRESETS
    )
  })

  it.each(EXACT_OR_SELF_LIMITING_PRESETS)(
    'trusts a home folder workspace for %s, whose trust there covers only the home',
    async (preset) => {
      await applyWorkspaceTrustOnThisHost(preset, state.home, thisHost())
      expect(trustWritten(preset)).toBe(true)
    }
  )

  it('trusts a home folder workspace for Codex under the key Codex looks up', async () => {
    await applyWorkspaceTrustOnThisHost('codex', state.home, thisHost())
    expect(readFileSync(join(state.home, '.codex', 'config.toml'), 'utf-8')).toContain(
      `[projects."${state.home}"]`
    )
  })

  it.each(PRESETS)(
    'keeps trust within a safe scope for %s when a linked worktree points to the home',
    async (preset) => {
      const worktree = join(root, 'worktrees', 'feature')
      await createRepository(state.home)
      await linkWorktree(state.home, worktree)
      await applyWorkspaceTrustOnThisHost(preset, worktree, thisHost())
      expect(trustWritten(preset)).toBe(preset !== 'claude')
    }
  )

  it("stores a Codex worktree's own path, not its main checkout", async () => {
    const worktree = join(root, 'worktrees', 'feature')
    await createRepository(state.home)
    await linkWorktree(state.home, worktree)
    await applyWorkspaceTrustOnThisHost('codex', worktree, thisHost())
    const written = readFileSync(join(state.home, '.codex', 'config.toml'), 'utf-8')
    expect(written).toContain(`[projects."${worktree}"]`)
    expect(written).not.toContain(`[projects."${state.home}"]`)
  })

  it('repairs worktree-only Claude trust and shares repository trust across concurrent launches', async () => {
    const repository = join(root, 'projects', 'app with spaces')
    await createRepository(repository)
    const worktrees = ['first', 'second', 'third'].map((name) => join(root, name))
    for (const worktree of worktrees) {
      await linkWorktree(repository, worktree)
    }
    const configFile = join(state.home, '.claude.json')
    writeFileSync(
      configFile,
      JSON.stringify({ projects: { [worktrees[0]]: { hasTrustDialogAccepted: true } } })
    )
    await Promise.all(
      worktrees.map((worktree) =>
        applyWorkspaceTrustOnThisHost('claude', worktree, thisHost({ deadlineMs: 15_000 }))
      )
    )
    expect(JSON.parse(readFileSync(configFile, 'utf-8'))).toEqual({
      projects: {
        [worktrees[0]]: { hasTrustDialogAccepted: true },
        [repository]: { hasTrustDialogAccepted: true }
      }
    })
  })

  it.each(['ancestor', 'symlink'] as const)(
    'does not grant Claude repository trust to a home through its %s',
    async (kind) => {
      const repository = kind === 'ancestor' ? join(root, 'home') : join(root, 'home-link')
      if (kind === 'symlink') {
        symlinkSync(state.home, repository, 'dir')
      }
      await createRepository(repository)
      const worktree = join(root, 'worktrees', 'feature')
      await linkWorktree(repository, worktree)
      await applyWorkspaceTrustOnThisHost('claude', worktree, thisHost())
      expect(JSON.parse(readFileSync(join(state.home, '.claude.json'), 'utf-8'))).toEqual({})
    }
  )

  it('keeps Claude trust scoped to a non-git folder workspace', async () => {
    const workspace = join(root, 'notes', 'subfolder')
    mkdirSync(workspace, { recursive: true })
    await applyWorkspaceTrustOnThisHost('claude', workspace, thisHost())
    expect(JSON.parse(readFileSync(join(state.home, '.claude.json'), 'utf-8'))).toEqual({
      projects: { [workspace]: { hasTrustDialogAccepted: true } }
    })
  })

  it('trusts the exact subfolder Codex starts in, inside a folder that is not a repo', async () => {
    const subfolder = join(root, 'notes', 'sub')
    mkdirSync(subfolder, { recursive: true })
    await applyWorkspaceTrustOnThisHost('codex', subfolder, thisHost())
    expect(readFileSync(join(state.home, '.codex', 'config.toml'), 'utf-8')).toContain(
      `[projects."${subfolder}"]`
    )
  })

  it.each(INHERITING_PRESETS)('writes no %s trust when the host knows no home', async (preset) => {
    const workspace = join(root, 'projects', 'app')
    mkdirSync(workspace, { recursive: true })
    await applyWorkspaceTrustOnThisHost(
      preset,
      workspace,
      thisHost({ homes: [null, '', undefined] })
    )
    expect(trustWritten(preset)).toBe(false)
  })

  it('contains a host description or writer that throws, so the launch proceeds', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const workspace = join(root, 'projects', 'app')
    mkdirSync(workspace, { recursive: true })
    await expect(
      applyWorkspaceTrustOnThisHost('claude', workspace, () => {
        throw new Error('homedir unavailable')
      })
    ).resolves.toBeUndefined()
    await expect(
      applyWorkspaceTrustOnThisHost(
        'codex',
        workspace,
        thisHost({
          codexConfigFiles: () => {
            throw new Error('userData unavailable')
          }
        })
      )
    ).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })
})
