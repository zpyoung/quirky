// Which daemon process env reaches the spawned shell, and how PATH is composed.
import { describe, expect, it, vi } from 'vitest'
import { delimiter } from 'node:path'
import type * as LocalPtyUtils from '../providers/local-pty-utils'

const {
  spawnMock,
  isPwshAvailableMock,
  validateWorkingDirectoryMock,
  resolveUnixShellPathMock,
  resolveAgentForegroundProcessMock
} = vi.hoisted(() => ({
  spawnMock: vi.fn(),
  isPwshAvailableMock: vi.fn(),
  resolveUnixShellPathMock: vi.fn((shellPath: string) => shellPath),
  resolveAgentForegroundProcessMock: vi.fn(),
  validateWorkingDirectoryMock: vi.fn((cwd: string) => {
    if (cwd.includes('definitely-missing')) {
      throw new Error(
        `Working directory "${cwd}" does not exist. It may have been deleted or is on an unmounted volume.`
      )
    }
  })
}))

vi.mock('node-pty', () => ({
  spawn: spawnMock
}))

vi.mock('../providers/local-pty-utils', async (importOriginal) => {
  const actual = await importOriginal<typeof LocalPtyUtils>()
  return {
    ...actual,
    resolveUnixShellPath: resolveUnixShellPathMock,
    validateWorkingDirectory: validateWorkingDirectoryMock,
    validateWorkingDirectoryAsync: validateWorkingDirectoryMock
  }
})

vi.mock('../providers/agent-foreground-process', () => ({
  resolveAgentForegroundProcessWithAvailability: async (...args: unknown[]) => {
    const value = await resolveAgentForegroundProcessMock(...args)
    return value && typeof value === 'object' && 'available' in value
      ? value
      : { available: true, processName: value }
  }
}))

import { createPtySubprocess } from './pty-subprocess'
import {
  LEGACY_TERMINAL_SHIM_ENV_KEYS,
  stripLegacyTerminalShimEnv
} from '../pty/legacy-terminal-shim-dir'
import { mockPtyProcess, useDaemonPtySubprocessEnv } from './pty-subprocess-test-harness'

describe('createPtySubprocess', () => {
  useDaemonPtySubprocessEnv({
    spawnMock,
    isPwshAvailableMock,
    resolveUnixShellPathMock,
    resolveAgentForegroundProcessMock,
    validateWorkingDirectoryMock
  })

  it('expands variables in PATH before spawning a Windows shell', async () => {
    spawnMock.mockReturnValue(mockPtyProcess())
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'win32' })

    try {
      await createPtySubprocess({
        sessionId: 'test',
        cols: 80,
        rows: 24,
        cwd: 'C:\\repo',
        env: {
          QUIRKY_AGENT_TEAMS_TEAM_ID: 'team-test',
          BUN_BE_BUN: '1',
          QUIRKY_TERMINAL_HOST_BIN: '/stale/quirky-terminal-host',
          quirky_agent_hook_node: 'C:\\Stale\\node.exe',
          QUIRKY_PATH_ROOT: 'C:\\Users\\quirky\\AppData\\Local',
          PATH: '%quirky_path_root%\\agy\\bin;C:\\Windows'
        }
      })
    } finally {
      if (platform) {
        Object.defineProperty(process, 'platform', platform)
      }
    }

    expect(spawnMock.mock.calls.at(-1)?.[2].env.QUIRKY_AGENT_HOOK_NODE).toBe(process.execPath)
    expect(spawnMock.mock.calls.at(-1)?.[2].env.quirky_agent_hook_node).toBeUndefined()
    expect(spawnMock.mock.calls.at(-1)?.[2].env).not.toHaveProperty('BUN_BE_BUN')
    expect(spawnMock.mock.calls.at(-1)?.[2].env).not.toHaveProperty('QUIRKY_TERMINAL_HOST_BIN')
    expect(spawnMock.mock.calls.at(-1)?.[2].env.PATH).toBe(
      'C:\\Users\\quirky\\AppData\\Local\\agy\\bin;C:\\Windows'
    )
  })

  it('does not inherit parent Quirky pane identity when caller omits pane env', async () => {
    const proc = mockPtyProcess()
    spawnMock.mockReturnValue(proc)
    const saved = {
      QUIRKY_PANE_KEY: process.env.QUIRKY_PANE_KEY,
      QUIRKY_TAB_ID: process.env.QUIRKY_TAB_ID,
      QUIRKY_WORKTREE_ID: process.env.QUIRKY_WORKTREE_ID,
      QUIRKY_WSL_CLI_DIR: process.env.QUIRKY_WSL_CLI_DIR,
      QUIRKY_QUIRKYD_MANAGED_ACTIVATION_ROOT: process.env.QUIRKY_QUIRKYD_MANAGED_ACTIVATION_ROOT,
      QUIRKY_REMOTE_VIEWER_CLIPBOARD: process.env.QUIRKY_REMOTE_VIEWER_CLIPBOARD
    }
    process.env.QUIRKY_QUIRKYD_MANAGED_ACTIVATION_ROOT = '/home/u/.quirky-remote/.activation'
    process.env.QUIRKY_REMOTE_VIEWER_CLIPBOARD = '1'
    process.env.QUIRKY_PANE_KEY = 'parent-tab:parent-leaf'
    process.env.QUIRKY_TAB_ID = 'parent-tab'
    process.env.QUIRKY_WORKTREE_ID = 'parent-worktree'
    process.env.QUIRKY_WSL_CLI_DIR = 'C:/parent/wsl-managed-cli'

    try {
      await createPtySubprocess({ sessionId: 'test', cols: 80, rows: 24 })
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
    }

    const env = spawnMock.mock.calls.at(-1)?.[2].env
    expect(env.QUIRKY_PANE_KEY).toBeUndefined()
    expect(env.QUIRKY_TAB_ID).toBeUndefined()
    expect(env.QUIRKY_WORKTREE_ID).toBeUndefined()
    expect(env.QUIRKY_WSL_CLI_DIR).toBeUndefined()
    // A user's `quirkyd --port` in this shell must stay operator-run, not client-managed.
    expect(env.QUIRKY_QUIRKYD_MANAGED_ACTIVATION_ROOT).toBeUndefined()
    expect(env.QUIRKY_REMOTE_VIEWER_CLIPBOARD).toBeUndefined()
  })

  it('preserves explicit child Quirky pane identity over parent env', async () => {
    const proc = mockPtyProcess()
    spawnMock.mockReturnValue(proc)
    const saved = {
      QUIRKY_PANE_KEY: process.env.QUIRKY_PANE_KEY,
      QUIRKY_TAB_ID: process.env.QUIRKY_TAB_ID,
      QUIRKY_WORKTREE_ID: process.env.QUIRKY_WORKTREE_ID
    }
    process.env.QUIRKY_PANE_KEY = 'parent-tab:parent-leaf'
    process.env.QUIRKY_TAB_ID = 'parent-tab'
    process.env.QUIRKY_WORKTREE_ID = 'parent-worktree'

    try {
      await createPtySubprocess({
        sessionId: 'test',
        cols: 80,
        rows: 24,
        env: {
          QUIRKY_PANE_KEY: 'child-tab:child-leaf',
          QUIRKY_TAB_ID: 'child-tab',
          QUIRKY_WORKTREE_ID: 'child-worktree'
        }
      })
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
    }

    const env = spawnMock.mock.calls.at(-1)?.[2].env
    expect(env.QUIRKY_PANE_KEY).toBe('child-tab:child-leaf')
    expect(env.QUIRKY_TAB_ID).toBe('child-tab')
    expect(env.QUIRKY_WORKTREE_ID).toBe('child-worktree')
  })

  it.each([
    // fish EXPORTS fish_history, so a daemon started from a fish pane would hand
    // every session the launching worktree's history file (STA-4682). Only the
    // name this spawn asked for — the isolated one, or the user's — may stand.
    ['drops an inherited Quirky fish_history', undefined, undefined],
    ['keeps the session this spawn injected', 'quirky_c0ffee', 'quirky_c0ffee'],
    ['keeps a caller-supplied value', 'mine', 'mine']
  ])('%s', async (_name, requested, expected) => {
    spawnMock.mockReturnValue(mockPtyProcess())
    const saved = process.env.fish_history
    process.env.fish_history = 'quirky_abc123'

    try {
      await createPtySubprocess({
        sessionId: 'test',
        cols: 80,
        rows: 24,
        ...(requested === undefined ? {} : { env: { fish_history: requested } })
      })
    } finally {
      if (saved === undefined) {
        delete process.env.fish_history
      } else {
        process.env.fish_history = saved
      }
    }

    expect(spawnMock.mock.calls.at(-1)?.[2].env.fish_history).toBe(expected)
  })

  it.each([
    // HISTFILE is exported too, so a daemon started from an Quirky pane would hand
    // every session the launching worktree's history file.
    ['drops an inherited Quirky HISTFILE', undefined, undefined],
    [
      'keeps the path this spawn injected',
      '/fake/userData/terminal-history/00112233445566aa/zsh_history',
      '/fake/userData/terminal-history/00112233445566aa/zsh_history'
    ],
    ['keeps a caller-supplied value', '/home/me/.zsh_history', '/home/me/.zsh_history']
  ])('%s', async (_name, requested, expected) => {
    spawnMock.mockReturnValue(mockPtyProcess())
    const saved = process.env.HISTFILE
    process.env.HISTFILE = '/fake/userData/terminal-history/aabbccddeeff0011/zsh_history'

    try {
      await createPtySubprocess({
        sessionId: 'test',
        cols: 80,
        rows: 24,
        ...(requested === undefined ? {} : { env: { HISTFILE: requested } })
      })
    } finally {
      if (saved === undefined) {
        delete process.env.HISTFILE
      } else {
        process.env.HISTFILE = saved
      }
    }

    expect(spawnMock.mock.calls.at(-1)?.[2].env.HISTFILE).toBe(expected)
  })

  it.each([
    // QUIRKY_HISTFILE is exported into every pane, so a daemon started from an
    // Quirky pane inherits one. Left in place it BOTH re-scopes the pane to
    // another worktree's history file (#11146) and wraps a zsh pane nothing
    // asked to wrap, since `history` is selected on its presence.
    ['drops an inherited Quirky QUIRKY_HISTFILE', undefined, undefined],
    [
      'keeps the path this spawn injected',
      '/fake/userData/terminal-history/00112233445566aa/zsh_history',
      '/fake/userData/terminal-history/00112233445566aa/zsh_history'
    ],
    ['keeps a caller-supplied value', '/home/me/.zsh_history', '/home/me/.zsh_history']
  ])('%s', async (_name, requested, expected) => {
    spawnMock.mockReturnValue(mockPtyProcess())
    const saved = process.env.QUIRKY_HISTFILE
    process.env.QUIRKY_HISTFILE = '/fake/userData/terminal-history/aabbccddeeff0011/zsh_history'

    try {
      await createPtySubprocess({
        sessionId: 'test',
        cols: 80,
        rows: 24,
        shellOverride: '/bin/zsh',
        ...(requested === undefined ? {} : { env: { QUIRKY_HISTFILE: requested } })
      })
    } finally {
      if (saved === undefined) {
        delete process.env.QUIRKY_HISTFILE
      } else {
        process.env.QUIRKY_HISTFILE = saved
      }
    }

    const env = spawnMock.mock.calls.at(-1)?.[2].env
    expect(env.QUIRKY_HISTFILE).toBe(expected)
    // The wrapping consequence: no inherited value may point a pane at Quirky's
    // ZDOTDIR that the client scoped no history for.
    expect(env.QUIRKY_SHELL_FEATURES).toBe(expected === undefined ? undefined : 'history')
  })

  it('does not inherit ELECTRON_RUN_AS_NODE from the daemon process env', async () => {
    // Why: the daemon is forked with ELECTRON_RUN_AS_NODE=1. If that flag
    // reaches user shells, nested Electron commands run as plain Node.
    const proc = mockPtyProcess()
    spawnMock.mockReturnValue(proc)
    const previous = process.env.ELECTRON_RUN_AS_NODE
    process.env.ELECTRON_RUN_AS_NODE = '1'

    try {
      await createPtySubprocess({ sessionId: 'test', cols: 80, rows: 24 })
    } finally {
      if (previous === undefined) {
        delete process.env.ELECTRON_RUN_AS_NODE
      } else {
        process.env.ELECTRON_RUN_AS_NODE = previous
      }
    }

    const env = spawnMock.mock.calls.at(-1)?.[2].env
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined()
  })

  it('does not forward a half-activated conda env from the daemon process env', async () => {
    // Why here as well as the main process: the daemon fork composes its own
    // inherited env, which main never sees, so it is the default terminal's
    // only chance to drop a CONDA_SHLVL sentinel left without a prefix (#14195).
    const proc = mockPtyProcess()
    spawnMock.mockReturnValue(proc)
    const saved = {
      CONDA_SHLVL: process.env.CONDA_SHLVL,
      CONDA_PREFIX: process.env.CONDA_PREFIX,
      CONDA_DEFAULT_ENV: process.env.CONDA_DEFAULT_ENV,
      CONDA_EXE: process.env.CONDA_EXE
    }
    delete process.env.CONDA_PREFIX
    process.env.CONDA_SHLVL = '1'
    process.env.CONDA_DEFAULT_ENV = 'base'
    process.env.CONDA_EXE = '/opt/miniconda3/bin/conda'

    try {
      await createPtySubprocess({ sessionId: 'test', cols: 80, rows: 24 })
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
    }

    const env = spawnMock.mock.calls.at(-1)?.[2].env
    expect(env.CONDA_SHLVL).toBeUndefined()
    expect(env.CONDA_DEFAULT_ENV).toBeUndefined()
    expect(env.CONDA_EXE).toBe('/opt/miniconda3/bin/conda')
  })

  it('does not inherit legacy attribution state from a pre-upgrade daemon', async () => {
    const proc = mockPtyProcess()
    spawnMock.mockReturnValue(proc)
    const saved = Object.fromEntries(
      [...LEGACY_TERMINAL_SHIM_ENV_KEYS, 'PATH'].map((key) => [key, process.env[key]])
    )
    process.env.QUIRKY_ENABLE_GIT_ATTRIBUTION = '1'
    process.env.QUIRKY_ATTRIBUTION_SHIM_DIR = '/tmp/quirky-terminal-attribution/posix'
    process.env.PATH = `/tmp/quirky-terminal-attribution/posix${delimiter}/usr/bin`

    try {
      await createPtySubprocess({ sessionId: 'test', cols: 80, rows: 24 })
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
    }

    const env = spawnMock.mock.calls.at(-1)?.[2].env
    expect(env.PATH).toBe('/usr/bin')
    for (const key of LEGACY_TERMINAL_SHIM_ENV_KEYS) {
      expect(env[key]).toBeUndefined()
    }
  })

  it('does not inherit NODE_ENV from the daemon process env', async () => {
    // Why: a dev-mode Quirky forks the daemon with NODE_ENV=development; leaking
    // Quirky's build mode into user shells breaks `next build` and Vitest.
    const proc = mockPtyProcess()
    spawnMock.mockReturnValue(proc)
    const previous = process.env.NODE_ENV
    process.env.NODE_ENV = 'development'

    try {
      await createPtySubprocess({ sessionId: 'test', cols: 80, rows: 24 })
    } finally {
      if (previous === undefined) {
        delete process.env.NODE_ENV
      } else {
        process.env.NODE_ENV = previous
      }
    }

    const env = spawnMock.mock.calls.at(-1)?.[2].env
    expect(env.NODE_ENV).toBeUndefined()
    const expectedEnv = { PATH: process.env.PATH ?? '' }
    stripLegacyTerminalShimEnv(expectedEnv, process.platform)
    expect(env.PATH).toBe(expectedEnv.PATH)
  })

  it('keeps an explicitly requested NODE_ENV for daemon PTY shells', async () => {
    // Why: only the ambient value is stripped; a caller-supplied NODE_ENV still wins.
    const proc = mockPtyProcess()
    spawnMock.mockReturnValue(proc)
    const previous = process.env.NODE_ENV
    process.env.NODE_ENV = 'development'

    try {
      await createPtySubprocess({
        sessionId: 'test',
        cols: 80,
        rows: 24,
        env: { NODE_ENV: 'production' }
      })
    } finally {
      if (previous === undefined) {
        delete process.env.NODE_ENV
      } else {
        process.env.NODE_ENV = previous
      }
    }

    const env = spawnMock.mock.calls.at(-1)?.[2].env
    expect(env.NODE_ENV).toBe('production')
  })

  it('does not inherit AppImage runtime env into daemon PTY shells', async () => {
    const proc = mockPtyProcess()
    spawnMock.mockReturnValue(proc)
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    const saved = {
      APPIMAGE: process.env.APPIMAGE,
      APPDIR: process.env.APPDIR,
      ARGV0: process.env.ARGV0,
      OWD: process.env.OWD,
      APPIMAGE_LIBRARY_PATH: process.env.APPIMAGE_LIBRARY_PATH,
      PATH: process.env.PATH,
      LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH
    }
    Object.defineProperty(process, 'platform', { value: 'linux' })
    process.env.APPIMAGE = '/data/apps/quirky.appimage'
    process.env.APPDIR = '/tmp/.mount_quirky123'
    process.env.ARGV0 = '/data/apps/quirky.appimage'
    process.env.OWD = '/home/user/project'
    process.env.APPIMAGE_LIBRARY_PATH = '/tmp/.mount_quirky123/usr/lib'
    process.env.PATH = ['/tmp/.mount_quirky123', '/tmp/.mount_quirky123/usr/sbin', '/usr/bin'].join(
      delimiter
    )
    process.env.LD_LIBRARY_PATH = ['/tmp/.mount_quirky123/usr/lib', '/opt/audio/lib'].join(
      delimiter
    )

    try {
      await createPtySubprocess({ sessionId: 'test', cols: 80, rows: 24 })
    } finally {
      if (platform) {
        Object.defineProperty(process, 'platform', platform)
      }
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
    }

    const env = spawnMock.mock.calls.at(-1)?.[2].env
    expect(env.APPIMAGE).toBeUndefined()
    expect(env.APPDIR).toBeUndefined()
    expect(env.ARGV0).toBeUndefined()
    expect(env.OWD).toBeUndefined()
    expect(env.APPIMAGE_LIBRARY_PATH).toBeUndefined()
    expect(env.PATH).toBe('/usr/bin')
    expect(env.LD_LIBRARY_PATH).toBe('/opt/audio/lib')
  })

  it('does not inherit parent agent hook endpoint for development hook env', async () => {
    const proc = mockPtyProcess()
    spawnMock.mockReturnValue(proc)
    const previousEndpoint = process.env.QUIRKY_AGENT_HOOK_ENDPOINT
    process.env.QUIRKY_AGENT_HOOK_ENDPOINT = '/tmp/stale-endpoint.env'

    try {
      await createPtySubprocess({
        sessionId: 'test',
        cols: 80,
        rows: 24,
        env: {
          QUIRKY_AGENT_HOOK_ENV: 'development',
          QUIRKY_AGENT_HOOK_PORT: '1234',
          QUIRKY_AGENT_HOOK_TOKEN: 'token',
          QUIRKY_AGENT_HOOK_VERSION: '1'
        }
      })
    } finally {
      if (previousEndpoint === undefined) {
        delete process.env.QUIRKY_AGENT_HOOK_ENDPOINT
      } else {
        process.env.QUIRKY_AGENT_HOOK_ENDPOINT = previousEndpoint
      }
    }

    const env = spawnMock.mock.calls.at(-1)?.[2].env
    expect(env.QUIRKY_AGENT_HOOK_ENDPOINT).toBeUndefined()
    expect(env.QUIRKY_AGENT_HOOK_ENV).toBe('development')
    expect(env.QUIRKY_AGENT_HOOK_PORT).toBe('1234')
    expect(env.QUIRKY_AGENT_HOOK_TOKEN).toBe('token')
  })

  it('preserves explicit development agent hook endpoint files', async () => {
    const proc = mockPtyProcess()
    spawnMock.mockReturnValue(proc)
    const previousEndpoint = process.env.QUIRKY_AGENT_HOOK_ENDPOINT
    process.env.QUIRKY_AGENT_HOOK_ENDPOINT = '/tmp/stale-endpoint.env'

    try {
      await createPtySubprocess({
        sessionId: 'test',
        cols: 80,
        rows: 24,
        env: {
          QUIRKY_AGENT_HOOK_ENV: 'development',
          QUIRKY_AGENT_HOOK_PORT: '1234',
          QUIRKY_AGENT_HOOK_TOKEN: 'token',
          QUIRKY_AGENT_HOOK_VERSION: '1',
          QUIRKY_AGENT_HOOK_ENDPOINT: '/tmp/fresh-endpoint.env'
        }
      })
    } finally {
      if (previousEndpoint === undefined) {
        delete process.env.QUIRKY_AGENT_HOOK_ENDPOINT
      } else {
        process.env.QUIRKY_AGENT_HOOK_ENDPOINT = previousEndpoint
      }
    }

    const env = spawnMock.mock.calls.at(-1)?.[2].env
    expect(env.QUIRKY_AGENT_HOOK_ENDPOINT).toBe('/tmp/fresh-endpoint.env')
    expect(env.QUIRKY_AGENT_HOOK_ENV).toBe('development')
    expect(env.QUIRKY_AGENT_HOOK_PORT).toBe('1234')
    expect(env.QUIRKY_AGENT_HOOK_TOKEN).toBe('token')
  })

  it('passes custom env to spawned process', async () => {
    const proc = mockPtyProcess()
    spawnMock.mockReturnValue(proc)

    await createPtySubprocess({
      sessionId: 'test',
      cols: 80,
      rows: 24,
      env: { MY_VAR: 'test-value' }
    })

    const lastCall = spawnMock.mock.calls.at(-1)!
    const spawnEnv = lastCall[2].env
    expect(spawnEnv.MY_VAR).toBe('test-value')
  })

  it('honors explicit terminal env overrides after deleting requested defaults', async () => {
    const proc = mockPtyProcess()
    spawnMock.mockReturnValue(proc)

    await createPtySubprocess({
      sessionId: 'test',
      cols: 80,
      rows: 24,
      env: {
        SHELL: '/bin/bash',
        TERM: 'screen-256color',
        PATH: '/tmp/quirky-agent-teams-bin:/usr/bin',
        QUIRKY_AGENT_TEAMS_TEAM_ID: 'team-test'
      },
      envToDelete: ['TERM_PROGRAM']
    })

    const lastCall = spawnMock.mock.calls.at(-1)!
    expect(lastCall[2].name).toBe('screen-256color')
    expect(lastCall[2].env.TERM).toBe('screen-256color')
    expect(lastCall[2].env.PATH.split(':')[0]).toBe('/tmp/quirky-agent-teams-bin')
    expect(lastCall[2].env.TERM_PROGRAM).toBeUndefined()
  })

  it('collapses its own env merge onto the requested Windows `Path` spelling', async () => {
    const proc = mockPtyProcess()
    spawnMock.mockReturnValue(proc)
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')

    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      await createPtySubprocess({
        sessionId: 'test',
        cols: 80,
        rows: 24,
        // Why: buildPtyHostEnv collapses Windows PATH onto one spelling before the daemon wire;
        // the daemon then spreads its own block underneath and can re-mint the other one.
        env: {
          Path: '/tmp/quirky-agent-teams-bin:/usr/bin',
          QUIRKY_AGENT_TEAMS_TEAM_ID: 'team-test'
        }
      })
    } finally {
      if (platform) {
        Object.defineProperty(process, 'platform', platform)
      }
    }

    const env = spawnMock.mock.calls.at(-1)![2].env
    expect(Object.keys(env).filter((key) => /^path$/i.test(key))).toEqual(['Path'])
    expect(env.Path.split(':')[0]).toBe('/tmp/quirky-agent-teams-bin')
  })

  it('keeps the daemon `PATH` block when the requested env has no path key', async () => {
    const proc = mockPtyProcess()
    spawnMock.mockReturnValue(proc)
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    const expectedEnv = { PATH: process.env.PATH ?? '' }
    stripLegacyTerminalShimEnv(expectedEnv, 'win32')

    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      await createPtySubprocess({ sessionId: 'test', cols: 80, rows: 24, env: { FOO: 'bar' } })
    } finally {
      if (platform) {
        Object.defineProperty(process, 'platform', platform)
      }
    }

    const env = spawnMock.mock.calls.at(-1)![2].env
    expect(env.PATH).toBe(expectedEnv.PATH)
  })

  it('preserves a duplicated path block supplied by main', async () => {
    const proc = mockPtyProcess()
    spawnMock.mockReturnValue(proc)
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')

    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      await createPtySubprocess({
        sessionId: 'test',
        cols: 80,
        rows: 24,
        env: { PATH: 'C:\\Live', Path: 'C:\\Shadowed' }
      })
    } finally {
      if (platform) {
        Object.defineProperty(process, 'platform', platform)
      }
    }

    const env = spawnMock.mock.calls.at(-1)![2].env
    expect(env.PATH).toBe('C:\\Live')
    expect(env.Path).toBe('C:\\Shadowed')
  })
})
