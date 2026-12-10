import { withFreshOmpLaunch } from '../../shared/omp-fresh-launch'
import { describe, expect, it, vi } from 'vitest'
import { piBuildPtyEnvMock, spawnMock } from './pty-ipc-mock-registry'
import { TEST_CODEX_HOME } from './pty-ipc-test-constants'
import { setupPtyIpcSuite } from './pty-ipc-test-harness'
import { registerPtyHandlers } from './pty/register-handlers'
import { buildPtyHostEnv } from './pty/host-env/assembly'
import { buildJcodeRuntimeDir, shouldInjectJcodeRuntimeDir } from '../../shared/jcode-runtime-dir'
import { makePaneKey } from '../../shared/stable-pane-id'
import { selectShellStartupFeatures } from '../shell-startup-features'
import {
  CODEX_REMOTE_VIEWER_SSH_CONNECTION,
  REMOTE_VIEWER_CLIPBOARD_ENV
} from '../../shared/remote-viewer-clipboard-env'
import { PI_CLIPBOARD_OSC52_ENV } from './pty/host-env/remote-viewer-clipboard-env'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { QuirkyRuntimeService } from '../runtime/quirky-runtime'

vi.mock('electron', () => import('./pty-ipc-mock-registry').then((m) => m.electronModuleMock()))
vi.mock('fs', () => import('./pty-ipc-mock-registry').then((m) => m.fsModuleMock()))
vi.mock('node-pty', () => import('./pty-ipc-mock-registry').then((m) => m.nodePtyModuleMock()))
vi.mock('node:child_process', async (importOriginal) =>
  (await import('./pty-ipc-mock-registry')).childProcessModuleMock(await importOriginal())
)
vi.mock('../opencode/hook-service', () =>
  import('./pty-ipc-mock-registry').then((m) => m.openCodeHookServiceModuleMock())
)
vi.mock('../mimo/hook-service', () =>
  import('./pty-ipc-mock-registry').then((m) => m.mimoHookServiceModuleMock())
)
vi.mock('../agent-hooks/server', () =>
  import('./pty-ipc-mock-registry').then((m) => m.agentHookServerModuleMock())
)
vi.mock('../pi/titlebar-extension-service', () =>
  import('./pty-ipc-mock-registry').then((m) => m.piTitlebarExtensionModuleMock())
)
vi.mock('../pwsh', () => import('./pty-ipc-mock-registry').then((m) => m.pwshModuleMock()))
vi.mock('../wsl', async (importOriginal) =>
  (await import('./pty-ipc-mock-registry')).wslModuleMock(await importOriginal())
)
vi.mock('../cli/linux-terminal-quirky-cli-shim', () =>
  import('./pty-ipc-mock-registry').then((m) => m.linuxCliShimModuleMock())
)
vi.mock('../memory/pty-registry', () =>
  import('./pty-ipc-mock-registry').then((m) => m.ptyRegistryModuleMock())
)
vi.mock('../agent-hooks/migration-unsupported-pty-state', () =>
  import('./pty-ipc-mock-registry').then((m) => m.migrationUnsupportedPtyModuleMock())
)
vi.mock('../codex/codex-pane-account-registry', () =>
  import('./pty-ipc-mock-registry').then((m) => m.codexPaneAccountRegistryModuleMock())
)
vi.mock('../codex/codex-state-db-backfill-recovery', () =>
  import('./pty-ipc-mock-registry').then((m) => m.codexBackfillRecoveryModuleMock())
)

describe('registerPtyHandlers', () => {
  const { handlers, mainWindow, spawnAndGetEnv, withBundledCli } = setupPtyIpcSuite()

  describe('spawn environment', () => {
    it.each(['/bin/bash', '/bin/zsh'])(
      'does not wrap a bare %s pane merely to expose this app CLI',
      (shellPath) => {
        const originalPlatform = process.platform
        Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
        try {
          const env = buildPtyHostEnv(
            'bare-cli-pane',
            {},
            {
              isPackaged: false,
              userDataPath: '/tmp/quirky-user-data',
              selectedCodexHomePath: null,
              agentStatusHooksEnabled: false
            }
          )
          expect(env.QUIRKY_CLI_BIN_DIR).toBe('/tmp/quirky-user-data/cli/bin')
          expect(
            selectShellStartupFeatures({
              shellPath,
              env,
              hasStartupCommand: false,
              waitsForShellReady: false,
              emitsStartupIdentity: false
            })
          ).toEqual([])
        } finally {
          Object.defineProperty(process, 'platform', {
            configurable: true,
            value: originalPlatform
          })
        }
      }
    )

    it.each(['pi', 'omp', 'prime-agent'] as const)(
      'prepares delayed %s hooks for the requested harness',
      (agent) => {
        piBuildPtyEnvMock.mockClear()
        buildPtyHostEnv(
          'delayed-agent',
          {},
          {
            isPackaged: true,
            userDataPath: '/tmp/quirky-user-data',
            selectedCodexHomePath: null,
            agentStatusHooksEnabled: true,
            launchCommand: `sleep 30 && ${agent}`
          }
        )
        expect(piBuildPtyEnvMock.mock.calls.map(([, , kind]) => kind)).toEqual([agent])
        expect(piBuildPtyEnvMock.mock.calls[0]?.[3]).toMatchObject({ materializeDefaultHome: true })
      }
    )

    it('does not install managed Pi extensions when Pi is disabled', () => {
      piBuildPtyEnvMock.mockClear()

      buildPtyHostEnv(
        'pty-pi-disabled',
        {},
        {
          isPackaged: true,
          userDataPath: '/tmp/quirky-user-data',
          selectedCodexHomePath: null,
          agentStatusHooksEnabled: true,
          disabledTuiAgents: ['pi']
        }
      )

      expect(piBuildPtyEnvMock.mock.calls.map(([, , kind]) => kind)).toEqual(['omp'])
    })

    it('does not install managed OMP extensions when OMP is disabled', () => {
      piBuildPtyEnvMock.mockClear()

      const env = buildPtyHostEnv(
        'pty-omp-disabled',
        {},
        {
          isPackaged: true,
          userDataPath: '/tmp/quirky-user-data',
          selectedCodexHomePath: null,
          launchCommand: 'omp',
          launchAgent: 'omp',
          agentStatusHooksEnabled: true,
          disabledTuiAgents: ['omp']
        }
      )

      expect(piBuildPtyEnvMock).not.toHaveBeenCalled()
      expect(env.QUIRKY_OMP_FRESH_CONFIG).toBe('/tmp/quirky-fresh-session.yml')
    })

    it('threads disabled Pi settings through a bare PTY spawn', async () => {
      piBuildPtyEnvMock.mockClear()

      await spawnAndGetEnv(undefined, undefined, undefined, () => ({
        agentStatusHooksEnabled: true,
        disabledTuiAgents: ['pi']
      }))

      expect(piBuildPtyEnvMock.mock.calls.map(([, , kind]) => kind)).toEqual(['omp'])
    })
    it('prepares fresh OMP settings even when status hooks are disabled', () => {
      const env = buildPtyHostEnv(
        'fresh-without-hooks',
        { QUIRKY_OMP_FRESH_CONFIG: '/other-host/stale.yml' },
        {
          isPackaged: true,
          userDataPath: '/tmp/quirky-user-data',
          selectedCodexHomePath: null,
          agentStatusHooksEnabled: false,
          launchCommand: withFreshOmpLaunch('omp', 'posix')
        }
      )
      expect(env.QUIRKY_OMP_FRESH_CONFIG).toBe('/tmp/quirky-fresh-session.yml')
      expect(env.QUIRKY_OMP_STATUS_EXTENSION).toBeUndefined()
    })

    it('routes headless browser launches through the owning Quirky workspace', () => {
      const inheritedBrowser = process.env.BROWSER
      delete process.env.BROWSER
      try {
        const env = buildPtyHostEnv(
          'pty-headless',
          {},
          {
            isPackaged: true,
            userDataPath: '/tmp/quirky-user-data',
            selectedCodexHomePath: null,
            agentStatusHooksEnabled: false,
            routeBrowserOpensToClient: true
          }
        )

        expect(env.BROWSER).toBe('quirky')
      } finally {
        if (inheritedBrowser === undefined) {
          delete process.env.BROWSER
        } else {
          process.env.BROWSER = inheritedBrowser
        }
      }
    })

    it('preserves an explicit browser command on headless runtimes', () => {
      const env = buildPtyHostEnv(
        'pty-custom-browser',
        { BROWSER: 'custom-browser %s' },
        {
          isPackaged: true,
          userDataPath: '/tmp/quirky-user-data',
          selectedCodexHomePath: null,
          agentStatusHooksEnabled: false,
          routeBrowserOpensToClient: true
        }
      )

      expect(env.BROWSER).toBe('custom-browser %s')
    })

    describe('Codex terminal clipboard on headless runtimes (#23530)', () => {
      it.each([
        ['codex', true, CODEX_REMOTE_VIEWER_SSH_CONNECTION],
        ['codex', false, undefined],
        ['claude', true, undefined],
        [undefined, true, undefined]
      ] as const)(
        'routes clipboard for %s with a remote viewer=%s and SSH_CONNECTION=%s',
        (launchAgent, remoteViewer, expected) => {
          vi.stubEnv('SSH_CONNECTION', undefined)
          vi.stubEnv('SSH_TTY', undefined)
          vi.stubEnv(PI_CLIPBOARD_OSC52_ENV, undefined)
          try {
            const env = buildPtyHostEnv(
              'pty-codex-clipboard',
              {},
              {
                isPackaged: true,
                userDataPath: '/tmp/quirky-user-data',
                selectedCodexHomePath: null,
                agentStatusHooksEnabled: false,
                launchCommand: launchAgent,
                launchAgent,
                routeBrowserOpensToClient: remoteViewer
              }
            )
            expect(env.SSH_CONNECTION).toBe(expected)
            expect(env[REMOTE_VIEWER_CLIPBOARD_ENV]).toBe(remoteViewer ? '1' : undefined)
            expect(env[PI_CLIPBOARD_OSC52_ENV]).toBe(remoteViewer ? '1' : undefined)
          } finally {
            vi.unstubAllEnvs()
          }
        }
      )
    })

    it('publishes a lifecycle signal after a successful renderer spawn', async () => {
      await spawnAndGetEnv()

      expect(mainWindow.webContents.send).toHaveBeenCalledWith('pty:spawned', {
        id: expect.any(String),
        incarnationId: expect.any(String),
        hostId: 'local'
      })
    })
    it('defaults LANG to en_US.UTF-8 when not inherited from process.env', async () => {
      const env = await spawnAndGetEnv(undefined, { LANG: undefined })
      expect(env.LANG).toBe('en_US.UTF-8')
    })
    it('inherits LANG from process.env when already set', async () => {
      const env = await spawnAndGetEnv(undefined, { LANG: 'ja_JP.UTF-8' })
      expect(env.LANG).toBe('ja_JP.UTF-8')
    })
    it('gives a renderer spawn its workspace port block and scrubs inherited ports without one', async () => {
      const spawnWithStore = async (allocate: () => { start: number; size: 10 } | null) => {
        handlers.clear()
        const store = {
          getRepos: () => [],
          getWorktreeMeta: () => ({ hostId: 'local', instanceId: 'i-1' }),
          setWorktreeMeta: () => undefined,
          allocateWorktreePortBlock: allocate
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: port-block assignment reads only these store members.
        registerPtyHandlers(mainWindow, undefined, undefined, undefined, undefined, store as never)
        await handlers.get('pty:spawn')!(null, { cols: 80, rows: 24, worktreeId: 'repo::/wt' })
        const env: Record<string, string> = spawnMock.mock.calls.at(-1)![2].env
        return env
      }
      const saved = process.env.PORT
      process.env.PORT = '3000'
      try {
        const withBlock = await spawnWithStore(() => ({ start: 41020, size: 10 }))
        expect([withBlock.PORT, withBlock.QUIRKY_PORT, withBlock.CONDUCTOR_PORT]).toEqual([
          '41020',
          '41020',
          '41020'
        ])
        const withoutBlock = await spawnWithStore(() => null)
        expect(withoutBlock).not.toHaveProperty('PORT')
        expect(withoutBlock).not.toHaveProperty('QUIRKY_PORT')
      } finally {
        if (saved === undefined) {
          delete process.env.PORT
        } else {
          process.env.PORT = saved
        }
      }
    })
    it('notifies the renderer once when a spawn first mirrors the port block, and not on the next spawn', async () => {
      const meta: { hostId: string; instanceId: string; portBlock?: { start: number; size: 10 } } =
        {
          hostId: 'local',
          instanceId: 'i-1'
        }
      const store = {
        getRepos: () => [],
        getWorktreeMeta: () => meta,
        setWorktreeMeta: (_target: unknown, updates: { portBlock?: { start: number; size: 10 } }) =>
          Object.assign(meta, updates),
        allocateWorktreePortBlock: () => ({ start: 41020, size: 10 as const })
      }
      const runtime = new QuirkyRuntimeService()
      const notified = vi.spyOn(runtime, 'notifyWorktreesChanged')
      handlers.clear()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: port-block assignment reads only these store members.
      registerPtyHandlers(mainWindow, runtime, undefined, undefined, undefined, store as never)
      const spawn = () =>
        handlers.get('pty:spawn')!(null, { cols: 80, rows: 24, worktreeId: 'repo::/wt' })

      await spawn()
      expect(notified).toHaveBeenCalledTimes(1)
      expect(notified).toHaveBeenCalledWith('repo', { invalidateGitScans: false })
      await spawn()
      expect(notified).toHaveBeenCalledTimes(1)
    })
    it('lets caller-provided env override LANG', async () => {
      const env = await spawnAndGetEnv({ LANG: 'fr_FR.UTF-8' })
      expect(env.LANG).toBe('fr_FR.UTF-8')
    })

    it('stamps a per-pane jcode runtime dir on local spawns', async () => {
      const leafId = '7bad1a11-ba5f-4d47-9761-d5d7ac6e975f'
      const tabId = 'tab-1'
      const paneKey = makePaneKey(tabId, leafId)
      handlers.clear()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the suite's mock BrowserWindow, widened the same way every other registerPtyHandlers call in this file does; the handler only touches webContents.send.
      registerPtyHandlers(mainWindow as never)
      await handlers.get('pty:spawn')!(null, {
        cols: 80,
        rows: 24,
        env: { QUIRKY_PANE_KEY: paneKey },
        tabId,
        leafId,
        worktreeId: 'wt-1'
      })
      const spawnedEnv: Record<string, string | undefined> =
        spawnMock.mock.calls.at(-1)?.[2]?.env ?? {}
      // Why: buildJcodeRuntimeDirEnv intentionally omits the var on win32.
      if (shouldInjectJcodeRuntimeDir(process.platform)) {
        expect(spawnedEnv.JCODE_RUNTIME_DIR).toBe(buildJcodeRuntimeDir(paneKey))
      } else {
        expect(spawnedEnv.JCODE_RUNTIME_DIR).toBeUndefined()
      }
    })
    it.skipIf(!shouldInjectJcodeRuntimeDir(process.platform)).each(['window', 'host'] as const)(
      '%s local spawn preserves its managed-dir failure policy',
      async (lane) => {
        const tabId = `jcode-fallback-${randomUUID()}`
        const leafId = randomUUID()
        const paneKey = makePaneKey(tabId, leafId)
        const managedDir = buildJcodeRuntimeDir(paneKey)
        const customDir = await mkdtemp(join(tmpdir(), 'quirky-jcode-fallback-'))
        const env = { JCODE_RUNTIME_DIR: customDir }
        let managedFileCreated = false
        try {
          await mkdir(dirname(managedDir), { recursive: true })
          await writeFile(managedDir, '', { flag: 'wx' })
          managedFileCreated = true
          const runtime = new QuirkyRuntimeService()
          const installed = vi.spyOn(runtime, 'setPtyController')
          handlers.clear()
          registerPtyHandlers(mainWindow, runtime)
          const controller = installed.mock.calls.at(-1)?.[0]
          const request = { cols: 80, rows: 24, env, tabId, leafId, worktreeId: 'wt-1' }
          if (lane === 'host') {
            if (!controller?.spawn) {
              throw new Error('Runtime controller was not installed')
            }
            await controller.spawn(request)
          } else {
            await handlers.get('pty:spawn')!(null, request)
          }
          const spawnedEnv = spawnMock.mock.calls.at(-1)?.[2]?.env
          expect(spawnedEnv?.JCODE_RUNTIME_DIR).toBe(lane === 'host' ? customDir : undefined)
          expect(spawnedEnv?.QUIRKY_PANE_KEY).toBe(paneKey)
          expect(env).toEqual({ JCODE_RUNTIME_DIR: customDir })
        } finally {
          if (managedFileCreated) {
            await rm(managedDir, { force: true })
          }
          await rm(customDir, { recursive: true, force: true })
        }
      }
    )
    it('strips inherited Claude child-session stamps from a local spawn env', async () => {
      // Why: the local provider spreads main's process.env, so a GUI launched from
      // inside a Claude session would stamp every pane as a nested child and Claude
      // would silently disable transcript persistence. Not gated on isDaemonHostSpawn.
      const env = await spawnAndGetEnv(undefined, {
        CLAUDE_CODE_CHILD_SESSION: '1',
        CLAUDE_CODE_SESSION_ID: '85935aed-98a7-4094-89a8-85c75e1a5a95',
        CLAUDE_CODE_BRIDGE_SESSION_ID: 'session_01UCkWN5nDXNyD1V7cfamCxa',
        CLAUDECODE: '1',
        CLAUDE_CODE_EXECPATH: '/old/claude',
        CLAUDE_CODE_ENTRYPOINT: 'cli'
      })
      expect(env.CLAUDE_CODE_CHILD_SESSION).toBeUndefined()
      expect(env.CLAUDE_CODE_SESSION_ID).toBeUndefined()
      expect(env.CLAUDE_CODE_BRIDGE_SESSION_ID).toBeUndefined()
      expect(env.CLAUDECODE).toBeUndefined()
      expect(env.CLAUDE_CODE_EXECPATH).toBeUndefined()
      expect(env.CLAUDE_CODE_ENTRYPOINT).toBeUndefined()
    })
    it('strips an inherited agent session id so a pane never claims that session', async () => {
      // Why: an Quirky launched inside a structured session inherits its id; every pane would then
      // present that session as its orchestration caller instead of its own terminal.
      const env = await spawnAndGetEnv(undefined, {
        QUIRKY_AGENT_SESSION_ID: 'a0b1c2d3-0000-4000-8000-00000000abcd',
        QUIRKY_STRUCTURED_SESSION: '1'
      })
      expect(env.QUIRKY_AGENT_SESSION_ID).toBeUndefined()
      expect(env.QUIRKY_STRUCTURED_SESSION).toBeUndefined()
    })
    it('keeps an explicitly requested Claude child-session stamp on a local spawn', async () => {
      const env = await spawnAndGetEnv(
        { CLAUDE_CODE_CHILD_SESSION: '1' },
        { CLAUDE_CODE_CHILD_SESSION: '1' }
      )
      expect(env.CLAUDE_CODE_CHILD_SESSION).toBe('1')
    })
    it('always sets TERM and COLORTERM regardless of env', async () => {
      const env = await spawnAndGetEnv()
      expect(env.TERM).toBe('xterm-256color')
      expect(env.COLORTERM).toBe('truecolor')
      expect(env.TERM_PROGRAM).toBe('Quirky')
    })
    it('hints inline-image support to agents via QUIRKY_IMAGE_PROTOCOL', async () => {
      const env = await spawnAndGetEnv()
      expect(env.QUIRKY_IMAGE_PROTOCOL).toBe('kitty')
    })
    it('guards a local agent terminal with scalar Git prompt variables only', async () => {
      const env = await spawnAndGetEnv(undefined, undefined, undefined, undefined, 'claude')
      expect(env.GIT_TERMINAL_PROMPT).toBe('0')
      expect(env.GCM_INTERACTIVE).toBe('never')
      expect(env.GIT_CONFIG_COUNT).toBe(process.env.GIT_CONFIG_COUNT)
    })
    it('guards a trusted local agent when its command uses a custom wrapper', async () => {
      const env = await spawnAndGetEnv(
        undefined,
        undefined,
        undefined,
        undefined,
        'cd /repo && custom-agent-wrapper',
        'claude'
      )
      expect(env.GIT_TERMINAL_PROMPT).toBe('0')
      expect(env.GCM_INTERACTIVE).toBe('never')
    })
    it('advertises OSC 8 hyperlink support via FORCE_HYPERLINK', async () => {
      // Why: supports-hyperlinks allowlists TERM_PROGRAM and reports false for Quirky, so FORCE_HYPERLINK=1 forces detection on (xterm.js handles OSC 8 natively).
      const env = await spawnAndGetEnv()
      expect(env.FORCE_HYPERLINK).toBe('1')
    })
    it('surfaces QUIRKY_APP_VERSION as TERM_PROGRAM_VERSION for TUI feature gating', async () => {
      const env = await spawnAndGetEnv(undefined, { QUIRKY_APP_VERSION: '1.2.3-test' })
      expect(env.TERM_PROGRAM_VERSION).toBe('1.2.3-test')
    })
    it('falls back to a placeholder version when QUIRKY_APP_VERSION is unset', async () => {
      const env = await spawnAndGetEnv(undefined, { QUIRKY_APP_VERSION: undefined })
      expect(env.TERM_PROGRAM_VERSION).toBe('0.0.0-dev')
    })
    it('injects the selected Codex home into Quirky terminal PTYs', async () => {
      const env = await withBundledCli(() =>
        spawnAndGetEnv(undefined, undefined, () => TEST_CODEX_HOME)
      )
      expect(env.CODEX_HOME).toBe(TEST_CODEX_HOME)
      expect(env.QUIRKY_CODEX_HOME).toBe(TEST_CODEX_HOME)
      // Why: the app prepares a native pane's Codex home; only WSL panes run the preflight.
      expect(env.QUIRKY_CODEX_LAUNCH_PREFLIGHT).toBeUndefined()
    })
    it('does not install the Codex launch preflight when Codex hooks are disabled', async () => {
      const env = await spawnAndGetEnv(
        undefined,
        undefined,
        () => TEST_CODEX_HOME,
        () => ({ agentStatusHooksEnabled: true, disabledTuiAgents: ['codex'] })
      )

      expect(env.CODEX_HOME).toBe(TEST_CODEX_HOME)
      expect(env.QUIRKY_CODEX_LAUNCH_PREFLIGHT).toBeUndefined()
    })
    it('resumes an automatic Codex session from its prepared originating home', async () => {
      const selectedHome = vi.fn(() => '/managed/current/home')
      const prepareResume = vi.fn(async () => ({
        outcome: 'resume' as const,
        codexHomePath: '/managed/origin/home'
      }))
      registerPtyHandlers(
        mainWindow as never,
        undefined,
        selectedHome,
        undefined,
        undefined,
        undefined,
        { prepareCodexSessionResume: prepareResume }
      )

      await handlers.get('pty:spawn')!(null, {
        cols: 80,
        rows: 24,
        command: 'codex resume session-a',
        launchAgent: 'codex',
        resumeProviderSession: {
          key: 'session_id',
          id: 'session-a',
          transcriptPath: '/managed/origin/home/sessions/2026/07/20/rollout-a.jsonl'
        }
      })

      const env = spawnMock.mock.calls.at(-1)![2].env as Record<string, string>
      expect(prepareResume).toHaveBeenCalledWith(
        expect.objectContaining({
          providerSession: expect.objectContaining({ id: 'session-a' }),
          target: { runtime: 'host' }
        })
      )
      expect(selectedHome).not.toHaveBeenCalled()
      expect(env.CODEX_HOME).toBe('/managed/origin/home')
      expect(env.QUIRKY_CODEX_HOME).toBe('/managed/origin/home')
    })
    it('blocks a shared-runtime resume when auth reconciliation fails', async () => {
      const selectedHome = vi.fn(() => {
        throw new Error('Cannot safely launch Codex while stale runtime auth remains.')
      })
      registerPtyHandlers(
        mainWindow as never,
        undefined,
        selectedHome,
        undefined,
        undefined,
        undefined,
        {
          prepareCodexSessionResume: async () => ({
            outcome: 'resume' as const,
            codexHomePath: '/managed/shared-mirror/home',
            reconcileSharedRuntimeAuth: true
          })
        }
      )

      await expect(
        handlers.get('pty:spawn')!(null, {
          cols: 80,
          rows: 24,
          command: 'codex resume session-a',
          launchAgent: 'codex',
          resumeProviderSession: {
            key: 'session_id',
            id: 'session-a',
            transcriptPath: '/managed/shared-mirror/home/sessions/2026/07/20/rollout-a.jsonl'
          }
        })
      ).rejects.toThrow('Cannot safely launch Codex while stale runtime auth remains.')

      expect(selectedHome).toHaveBeenCalledTimes(1)
      expect(spawnMock).not.toHaveBeenCalled()
    })
    it('overrides an unmarked custom home when the resumed session originated in real home', async () => {
      const selectedHome = vi.fn(() => '/managed/current/home')
      const systemHome = '/Users/example/.codex'
      registerPtyHandlers(
        mainWindow as never,
        undefined,
        selectedHome,
        undefined,
        undefined,
        undefined,
        {
          prepareCodexSessionResume: async () => ({
            outcome: 'resume' as const,
            codexHomePath: systemHome
          })
        }
      )

      await handlers.get('pty:spawn')!(null, {
        cols: 80,
        rows: 24,
        command: 'codex resume session-a',
        env: { CODEX_HOME: '/custom/codex', REMOVE_ME: 'stale' },
        envToDelete: ['CODEX_HOME', 'QUIRKY_CODEX_HOME', 'REMOVE_ME'],
        launchAgent: 'codex',
        resumeProviderSession: {
          key: 'session_id',
          id: 'session-a',
          transcriptPath: '/Users/example/.codex/sessions/2026/07/20/rollout-a.jsonl'
        }
      })

      const env = spawnMock.mock.calls.at(-1)![2].env as Record<string, string>
      expect(selectedHome).not.toHaveBeenCalled()
      expect(env.CODEX_HOME).toBe(systemHome)
      expect(env.QUIRKY_CODEX_HOME).toBe(systemHome)
      expect(env.REMOVE_ME).toBeUndefined()
    })
    it('does not fall back to the selected account when automatic resume provenance is rejected', async () => {
      const selectedHome = vi.fn(() => '/managed/current/home')
      registerPtyHandlers(
        mainWindow as never,
        undefined,
        selectedHome,
        undefined,
        undefined,
        undefined,
        {
          prepareCodexSessionResume: async () => {
            throw new Error('origin unavailable')
          }
        }
      )

      await expect(
        handlers.get('pty:spawn')!(null, {
          cols: 80,
          rows: 24,
          command: 'codex resume session-a',
          launchAgent: 'codex',
          resumeProviderSession: {
            key: 'session_id',
            id: 'session-a',
            transcriptPath: '/managed/origin/home/sessions/2026/07/20/rollout-a.jsonl'
          }
        })
      ).rejects.toThrow('origin unavailable')

      expect(selectedHome).not.toHaveBeenCalled()
      expect(spawnMock).not.toHaveBeenCalled()
    })
  })
})
