import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ClaudeFolderTrustFile from './claude/claude-folder-trust-file'

const CODEX_CONFIG_FILES = ['/quirky/codex-home/config.toml', '/home/u/.codex/config.toml']

const mocks = vi.hoisted(() => ({
  codex: vi.fn<(path: string, configFiles: readonly string[]) => Promise<void>>(async () => {}),
  cursor: vi.fn<(path: string, home: string) => void>(),
  copilot: vi.fn<(path: string, home: string) => void>(),
  antigravity: vi.fn<(path: string, home: string) => void>(),
  qoder: vi.fn<(path: string, home: string) => void>(),
  codexConfigFiles: vi.fn<(agentHome: string) => string[]>(() => CODEX_CONFIG_FILES),
  claudeGrant: vi.fn<typeof ClaudeFolderTrustFile.grantClaudeWorkspaceTrust>(),
  claudeRepository: vi.fn<(path: string) => Promise<string | null>>(async () => null)
}))

vi.mock('./agent-trust-presets', () => ({
  markCodexProjectTrusted: mocks.codex,
  markCursorWorkspaceTrusted: mocks.cursor,
  markCopilotFolderTrusted: mocks.copilot,
  markAntigravityWorkspaceTrusted: mocks.antigravity
}))
vi.mock('./codex/codex-home-paths', () => ({
  getLocalCodexTrustConfigFiles: mocks.codexConfigFiles
}))
vi.mock('./git/repo-detection', () => ({
  getLinkedWorktreeMainRepoRootAsync: mocks.claudeRepository
}))
vi.mock('./qoder/workspace-trust', () => ({ markQoderWorkspaceTrusted: mocks.qoder }))
vi.mock('./claude/claude-folder-trust-file', async (importOriginal) => {
  const actual = await importOriginal<typeof ClaudeFolderTrustFile>()
  mocks.claudeGrant.mockImplementation(actual.grantClaudeWorkspaceTrust)
  return { ...actual, grantClaudeWorkspaceTrust: mocks.claudeGrant }
})

import { applyAgentWorkspaceTrust, type AgentTrustLaunchContext } from './agent-workspace-trust'
import { applyAgentWorkspaceTrustToSpawn } from './agent-workspace-trust-spawn'
import { pluginFolderPath } from './plugins/plugin-session-workspaces'
import {
  AGENT_TRUST_WRITE_DEADLINE_MS,
  SHORT_AGENT_TRUST_WRITE_DEADLINE_MS
} from './agent-trust-write-deadline'

const WORKSPACE = '/workspace/app'
const local: AgentTrustLaunchContext = {
  env: {},
  claudeAuth: null,
  connectionId: null
}

function pending(): { promise: Promise<void>; release: () => void } {
  let release!: () => void
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('applyAgentWorkspaceTrust on this machine', () => {
  it.each([
    ['codex', mocks.codex],
    ['cursor', mocks.cursor],
    ['copilot', mocks.copilot],
    ['qoder', mocks.qoder],
    // Why: one of the old copied switches omitted Antigravity, so workers launched there asked.
    ['antigravity', mocks.antigravity]
  ] as const)('writes the %s preset for the workspace', async (preset, writer) => {
    await expect(applyAgentWorkspaceTrust(preset, WORKSPACE, local)).resolves.toEqual({})
    expect(writer).toHaveBeenCalledWith(
      WORKSPACE,
      preset === 'codex' ? CODEX_CONFIG_FILES : homedir()
    )
  })

  it('writes per-user trust under the home the launch env names, where the agent reads it', async () => {
    const context = { ...local, env: { HOME: '/home/agent', USERPROFILE: '/home/agent' } }
    for (const preset of ['codex', 'cursor', 'copilot', 'qoder', 'antigravity'] as const) {
      await applyAgentWorkspaceTrust(preset, WORKSPACE, context)
    }
    expect(mocks.codexConfigFiles).toHaveBeenCalledWith('/home/agent')
    for (const writer of [mocks.cursor, mocks.copilot, mocks.qoder, mocks.antigravity]) {
      expect(writer).toHaveBeenCalledWith(WORKSPACE, '/home/agent')
    }
  })

  it('contains a rejected or throwing write so the launch proceeds', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mocks.codex.mockRejectedValueOnce(new Error('write failed'))
    mocks.cursor.mockImplementationOnce(() => {
      throw new Error('write failed')
    })
    await expect(applyAgentWorkspaceTrust('codex', WORKSPACE, local)).resolves.toEqual({})
    await expect(applyAgentWorkspaceTrust('cursor', WORKSPACE, local)).resolves.toEqual({})
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })

  it('gives only Codex the long deadline its shared config lane needs', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const codexWrite = pending()
    mocks.codex.mockReturnValueOnce(codexWrite.promise)
    let codexSettled = false
    const codex = applyAgentWorkspaceTrust('codex', WORKSPACE, local).then(() => {
      codexSettled = true
    })
    await vi.advanceTimersByTimeAsync(SHORT_AGENT_TRUST_WRITE_DEADLINE_MS + 1)
    expect(codexSettled).toBe(false)
    await vi.advanceTimersByTimeAsync(AGENT_TRUST_WRITE_DEADLINE_MS)
    await codex
    expect(codexSettled).toBe(true)
    codexWrite.release()
    warn.mockRestore()
  })

  // Why: a config dir that does not exist keeps a regression here from writing a real config.
  const noConfig = {
    ...local,
    env: { CLAUDE_CONFIG_DIR: join(tmpdir(), 'quirky-no-claude-config') }
  }
  it.each([
    ['the home folder', homedir(), noConfig],
    [
      'the home the spawn env names',
      '/home/agent',
      { ...noConfig, env: { ...noConfig.env, HOME: '/home/agent' } }
    ],
    ['a filesystem root', '/', noConfig]
  ])(
    'never pre-trusts %s for an agent that inherits trust from it',
    async (_label, workspacePath, context) => {
      for (const preset of ['claude', 'copilot', 'qoder'] as const) {
        await expect(applyAgentWorkspaceTrust(preset, workspacePath, context)).resolves.toEqual({})
      }
      for (const writer of [mocks.copilot, mocks.qoder, mocks.claudeGrant]) {
        expect(writer).not.toHaveBeenCalled()
      }
    }
  )

  it('trusts the home folder for Codex, Cursor and Antigravity, whose trust there stays there', async () => {
    for (const preset of ['codex', 'cursor', 'antigravity'] as const) {
      await applyAgentWorkspaceTrust(preset, homedir(), noConfig)
    }
    expect(mocks.codex).toHaveBeenCalledWith(homedir(), CODEX_CONFIG_FILES)
    expect(mocks.cursor).toHaveBeenCalledWith(homedir(), homedir())
    expect(mocks.antigravity).toHaveBeenCalledWith(homedir(), homedir())
  })

  it('never pre-trusts a home reached through a symlink, since the writers store the realpath', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'quirky-agent-trust-home-')))
    try {
      const home = join(root, 'home')
      mkdirSync(home)
      symlinkSync(home, join(root, 'home-link'), 'junction')
      const cases = [
        [join(root, 'home-link'), home],
        [home, join(root, 'home-link')]
      ]
      for (const [workspacePath, homePath] of cases) {
        const context = { ...noConfig, env: { ...noConfig.env, HOME: homePath } }
        for (const preset of ['claude', 'copilot', 'qoder'] as const) {
          await applyAgentWorkspaceTrust(preset, workspacePath, context)
        }
      }
      for (const writer of [mocks.copilot, mocks.qoder, mocks.claudeGrant]) {
        expect(writer).not.toHaveBeenCalled()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('applyAgentWorkspaceTrust for Claude', () => {
  let root: string

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'quirky-agent-trust-')))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('grants in the config file the final spawn env names', async () => {
    writeFileSync(join(root, '.claude.json'), '{}')
    await applyAgentWorkspaceTrust('claude', root, {
      ...local,
      env: { CLAUDE_CONFIG_DIR: root }
    })
    expect(JSON.parse(readFileSync(join(root, '.claude.json'), 'utf-8'))).toEqual({
      projects: { [root]: { hasTrustDialogAccepted: true } }
    })
  })

  it.each(['claude', 'claude-agent-teams'] as const)(
    'writes trust for a plugin-owned workstream folder before a floating %s launch completes',
    async (launchAgent) => {
      const workspace = pluginFolderPath(root, 'quirky.workstreams', 'digest')
      mkdirSync(workspace, { recursive: true })
      const configFile = join(root, '.claude.json')
      const existing = { projects: { '/other/project': { allowedTools: ['Read'] } } }
      writeFileSync(configFile, JSON.stringify(existing))

      await applyAgentWorkspaceTrustToSpawn({
        launchAgent,
        worktreeId: 'global-floating-terminal',
        cwd: workspace,
        store: {
          getFolderWorkspace: () => undefined,
          getDataFile: () => join(root, 'data.json')
        },
        isFreshLaunch: true,
        settings: { agentWorkspaceTrustEnabled: true },
        env: { CLAUDE_CONFIG_DIR: root },
        claudeAuth: null,
        connectionId: null,
        spawnOptions: {}
      })

      expect(JSON.parse(readFileSync(configFile, 'utf-8'))).toEqual({
        projects: {
          ...existing.projects,
          [workspace]: { hasTrustDialogAccepted: true }
        }
      })
    }
  )

  it.each([
    ['the trust setting is off', () => ({ settings: { agentWorkspaceTrustEnabled: false } })],
    ['the terminal is being restored', () => ({ isFreshLaunch: false })],
    ['the start folder is a user folder', () => ({ cwd: join(root, 'code') })],
    ['the start folder is the home', () => ({ cwd: root })],
    ['the start folder is a filesystem root', () => ({ cwd: '/' })],
    ['the start folder is the plugin root', () => ({ cwd: join(root, 'plugin-workspaces') })],
    [
      'the start folder contains all of a plugin’s workspaces',
      () => ({ cwd: join(root, 'plugin-workspaces', 'quirky.workstreams') })
    ],
    [
      'the start folder only shares the plugin-root prefix',
      () => ({ cwd: join(root, 'plugin-workspaces-other', 'quirky.workstreams', 'digest') })
    ],
    ['the workspace is unresolved', () => ({ worktreeId: 'folder:missing' })]
  ] as const)(
    'leaves Claude trust unchanged for a floating launch when %s',
    async (_label, overrides) => {
      const configFile = join(root, '.claude.json')
      const workspace = pluginFolderPath(root, 'quirky.workstreams', 'digest')
      mkdirSync(workspace, { recursive: true })
      mkdirSync(join(root, 'code'))
      writeFileSync(configFile, '{}')
      await applyAgentWorkspaceTrustToSpawn({
        launchAgent: 'claude',
        worktreeId: 'global-floating-terminal',
        cwd: workspace,
        store: {
          getFolderWorkspace: () => undefined,
          getDataFile: () => join(root, 'data.json')
        },
        isFreshLaunch: true,
        settings: { agentWorkspaceTrustEnabled: true },
        env: { HOME: root, CLAUDE_CONFIG_DIR: root },
        claudeAuth: null,
        connectionId: null,
        spawnOptions: {},
        ...overrides()
      })
      expect(JSON.parse(readFileSync(configFile, 'utf-8'))).toEqual({})
    }
  )

  it('does not trust a plugin-folder symlink into an unrelated user folder', async () => {
    const workspace = pluginFolderPath(root, 'quirky.workstreams', 'digest')
    const userFolder = join(root, 'code')
    mkdirSync(join(root, 'plugin-workspaces', 'quirky.workstreams'), { recursive: true })
    mkdirSync(userFolder)
    symlinkSync(userFolder, workspace, 'dir')
    const configFile = join(root, '.claude.json')
    writeFileSync(configFile, '{}')

    expect(
      applyAgentWorkspaceTrustToSpawn({
        launchAgent: 'claude',
        worktreeId: 'global-floating-terminal',
        cwd: workspace,
        store: {
          getFolderWorkspace: () => undefined,
          getDataFile: () => join(root, 'data.json')
        },
        isFreshLaunch: true,
        settings: { agentWorkspaceTrustEnabled: true },
        env: { CLAUDE_CONFIG_DIR: root },
        claudeAuth: null,
        connectionId: null,
        spawnOptions: {}
      })
    ).toBeNull()
    expect(JSON.parse(readFileSync(configFile, 'utf-8'))).toEqual({})
    expect(mocks.claudeGrant).not.toHaveBeenCalled()
  })

  it('gives a local Claude write a short budget, after which Claude asks', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const grant = pending()
    mocks.claudeGrant.mockReturnValueOnce(grant.promise.then(() => 'granted' as const))
    let settled = false
    const claude = applyAgentWorkspaceTrust('claude', root, {
      ...local,
      env: { CLAUDE_CONFIG_DIR: root }
    }).then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(SHORT_AGENT_TRUST_WRITE_DEADLINE_MS - 1)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(2)
    await claude
    expect(settled).toBe(true)
    expect(String(warn.mock.calls[0]?.[0])).toContain('did not settle')
    grant.release()
    warn.mockRestore()
  })

  it('bounds Claude repository discovery as well as the config write', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const discovery = pending()
    mocks.claudeRepository.mockReturnValueOnce(discovery.promise.then(() => null))
    mocks.claudeGrant.mockResolvedValueOnce('unchanged')
    const launch = applyAgentWorkspaceTrust('claude', root, {
      ...local,
      env: { CLAUDE_CONFIG_DIR: root }
    })
    await vi.advanceTimersByTimeAsync(SHORT_AGENT_TRUST_WRITE_DEADLINE_MS + 1)
    await expect(launch).resolves.toEqual({})
    expect(mocks.claudeGrant).not.toHaveBeenCalled()
    expect(String(warn.mock.calls[0]?.[0])).toContain('did not settle')
    discovery.release()
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.claudeGrant).toHaveBeenCalledWith({ configFile: join(root, '.claude.json') }, root)
    warn.mockRestore()
  })

  it.each(['claude', 'codex', 'cursor', 'copilot', 'qoder', 'antigravity'] as const)(
    'hands an SSH %s launch to the relay instead of writing anything here',
    async (preset) => {
      await expect(
        applyAgentWorkspaceTrust(preset, '/srv/wt', { ...local, connectionId: 'ssh-1' })
      ).resolves.toEqual({ agentWorkspaceTrust: { workspacePath: '/srv/wt' } })
      for (const writer of [
        mocks.codex,
        mocks.cursor,
        mocks.copilot,
        mocks.qoder,
        mocks.antigravity,
        mocks.claudeGrant
      ]) {
        expect(writer).not.toHaveBeenCalled()
      }
    }
  )
})
