import type * as GitRunner from './git/runner'

import { describe, expect, it, vi } from 'vitest'
import { makeHookTestRepo } from './hooks-test-fixtures'

// Mock fs used by the runner-script writers
vi.mock('fs', () => ({
  readFileSync: vi.fn(),
  existsSync: vi.fn(),
  mkdirSync: vi.fn(),
  writeFileSync: vi.fn(),
  rmSync: vi.fn(),
  chmodSync: vi.fn()
}))

const { gitExecFileSyncMock } = vi.hoisted(() => ({
  gitExecFileSyncMock: vi.fn()
}))

vi.mock('child_process', () => ({
  exec: vi.fn(),
  execFile: vi.fn(),
  execFileSync: vi.fn(),
  // runner.ts imports spawn from child_process transitively.
  spawn: vi.fn()
}))

vi.mock('./git/runner', async () => ({
  ...(await vi.importActual<typeof GitRunner>('./git/runner')),
  gitExecFileSync: gitExecFileSyncMock
}))

describe('runner script builders', () => {
  it('builds POSIX runners without regex-wide CRLF normalization', async () => {
    const { buildPosixRunnerScript } = await import('./setup-runner-script-text')
    const script = `${'echo setup\r\n'.repeat(10_000)}echo done`
    const replaceSpy = vi.spyOn(String.prototype, 'replace')

    try {
      const result = buildPosixRunnerScript(script)

      expect(result.startsWith('#!/usr/bin/env bash\nset -e\necho setup\n')).toBe(true)
      expect(result.endsWith('echo done\n')).toBe(true)
      const usedCrlfReplace = replaceSpy.mock.calls.some(
        ([pattern]) => pattern instanceof RegExp && pattern.source === '\\r\\n'
      )
      expect(usedCrlfReplace).toBe(false)
    } finally {
      replaceSpy.mockRestore()
    }
  })
})

describe('createSetupRunnerScript', () => {
  const makeRepo = (setupAgentStartupPolicy?: 'start-immediately' | 'wait-for-setup') =>
    makeHookTestRepo({
      mode: 'auto',
      setupAgentStartupPolicy,
      scripts: { setup: '', archive: '' }
    })

  it('writes POSIX setup runners for shebang-declared scripts', async () => {
    gitExecFileSyncMock.mockReset()
    gitExecFileSyncMock.mockReturnValue('/test/repo/.git/quirky/setup-runner.sh\n')
    const fs = await import('node:fs')
    const writeFileSyncMock = vi.mocked(fs.writeFileSync)
    const chmodSyncMock = vi.mocked(fs.chmodSync)
    writeFileSyncMock.mockClear()
    chmodSyncMock.mockClear()
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })

    try {
      const { createSetupRunnerScript } = await import('./worktree-runner-script')
      const result = createSetupRunnerScript(
        makeRepo(),
        '/test/worktree',
        '#!/usr/bin/env bash\r\npnpm install\r\nnpm run build'
      )

      expect(gitExecFileSyncMock).toHaveBeenCalledWith(
        ['rev-parse', '--git-path', 'quirky/setup-runner.sh'],
        { cwd: '/test/worktree' }
      )
      expect(writeFileSyncMock).toHaveBeenCalledWith(
        '/test/repo/.git/quirky/setup-runner.sh',
        '#!/usr/bin/env bash\nset -e\npnpm install\nnpm run build\n',
        'utf-8'
      )
      expect(chmodSyncMock).toHaveBeenCalledWith('/test/repo/.git/quirky/setup-runner.sh', 0o755)
      expect(result.runnerScriptPath).toBe('/test/repo/.git/quirky/setup-runner.sh')
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
    }
  })

  it('replays interpreter flags declared on the shebang line', async () => {
    // Regression: the runner is launched as `bash <path>`, so `-euo pipefail` on the script's
    // own `#!` line never reaches the interpreter unless the runner re-applies it.
    gitExecFileSyncMock.mockReset()
    gitExecFileSyncMock.mockReturnValue('/test/repo/.git/quirky/setup-runner.sh\n')
    const fs = await import('node:fs')
    const writeFileSyncMock = vi.mocked(fs.writeFileSync)
    writeFileSyncMock.mockClear()
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })

    try {
      const { createSetupRunnerScript } = await import('./worktree-runner-script')
      createSetupRunnerScript(
        makeRepo(),
        '/test/worktree',
        '#!/usr/bin/env -S bash -euo pipefail\nmake build | tee build.log'
      )

      expect(writeFileSyncMock).toHaveBeenCalledWith(
        '/test/repo/.git/quirky/setup-runner.sh',
        '#!/usr/bin/env bash\nset -e\nset -euo pipefail\nmake build | tee build.log\n',
        'utf-8'
      )
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
    }
  })

  it('keeps POSIX runner behavior on POSIX platforms', async () => {
    gitExecFileSyncMock.mockReset()
    gitExecFileSyncMock.mockReturnValue('/test/repo/.git/quirky/setup-runner.sh\n')
    const fs = await import('node:fs')
    const writeFileSyncMock = vi.mocked(fs.writeFileSync)
    const chmodSyncMock = vi.mocked(fs.chmodSync)
    writeFileSyncMock.mockClear()
    chmodSyncMock.mockClear()
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })

    try {
      const { createSetupRunnerScript } = await import('./worktree-runner-script')
      createSetupRunnerScript(makeRepo(), '/test/worktree', 'pnpm install')

      expect(gitExecFileSyncMock).toHaveBeenCalledWith(
        ['rev-parse', '--git-path', 'quirky/setup-runner.sh'],
        { cwd: '/test/worktree' }
      )
      expect(writeFileSyncMock).toHaveBeenCalledWith(
        '/test/repo/.git/quirky/setup-runner.sh',
        '#!/usr/bin/env bash\nset -e\npnpm install\n',
        'utf-8'
      )
      expect(chmodSyncMock).toHaveBeenCalledWith('/test/repo/.git/quirky/setup-runner.sh', 0o755)
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
    }
  })

  it('waits when either local or project policy requires completed setup', async () => {
    gitExecFileSyncMock.mockReset()
    gitExecFileSyncMock.mockReturnValue('/test/repo/.git/quirky/setup-runner.sh\n')
    const { createSetupRunnerScript } = await import('./worktree-runner-script')

    expect(
      createSetupRunnerScript(makeRepo(), '/test/worktree', 'echo setup').waitForAgentStartup
    ).toBeUndefined()
    expect(
      createSetupRunnerScript(makeRepo('start-immediately'), '/test/worktree', 'echo setup')
        .waitForAgentStartup
    ).toBeUndefined()
    expect(
      createSetupRunnerScript(makeRepo('wait-for-setup'), '/test/worktree', 'echo setup')
        .waitForAgentStartup
    ).toBe(true)
    expect(
      createSetupRunnerScript(
        makeRepo('start-immediately'),
        '/test/worktree',
        'echo setup',
        'wait-for-setup'
      ).waitForAgentStartup
    ).toBe(true)
    expect(
      createSetupRunnerScript(
        makeRepo('wait-for-setup'),
        '/test/worktree',
        'echo setup',
        'start-immediately'
      ).waitForAgentStartup
    ).toBe(true)
  })

  it('marks setup-runner terminals for the always-on credential guard', async () => {
    gitExecFileSyncMock.mockReset()
    gitExecFileSyncMock.mockReturnValue('/test/repo/.git/quirky/setup-runner.sh\n')
    const { createSetupRunnerScript } = await import('./worktree-runner-script')

    const setup = createSetupRunnerScript(makeRepo(), '/test/worktree', 'git fetch')

    expect(setup.envVars).toMatchObject({
      QUIRKY_ROOT_PATH: '/test/repo',
      QUIRKY_WORKTREE_PATH: '/test/worktree',
      QUIRKY_INTERNAL_TERMINAL_GIT_CREDENTIAL_GUARD_POLICY: 'guard'
    })
  })
})
