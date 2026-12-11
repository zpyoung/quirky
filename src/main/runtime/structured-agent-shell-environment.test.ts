import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as loginShell from '../startup/login-shell-environment'
import { resolveAgainAfterRefreshOnMissingProgram } from '../native-chat/structured-agent-command-resolution'
import {
  createStructuredAgentEnvironmentResolvers,
  structuredAgentBaseEnvironment,
  structuredAgentProxyOverlay
} from './structured-agent-shell-environment'

const spawnProcessMock = vi.hoisted(() =>
  vi.fn((): EventEmitter => {
    throw new Error('Unexpected login-shell probe')
  })
)

vi.mock('@quirky/process-host', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  spawnProcess: spawnProcessMock
}))

const fallbackEnv = { PATH: '/fixture/app/bin' }

vi.mock('../startup/login-shell-environment', async (importOriginal) => {
  const real = await importOriginal<typeof loginShell>()
  const fixtureOptions = () => ({ shellOverride: '/fixture/login-shell', env: fallbackEnv })
  return {
    ...real,
    captureLoginShellEnvironment: (options: loginShell.ResolveLoginShellEnvironmentOptions = {}) =>
      real.captureLoginShellEnvironment({ ...options, ...fixtureOptions() }),
    resolveLoginShellEnvironment: (options: loginShell.ResolveLoginShellEnvironmentOptions = {}) =>
      real.resolveLoginShellEnvironment({ ...options, ...fixtureOptions() })
  }
})

const INHERIT_ALL = { inheritAll: true, names: [] }
const INITIAL_CAPTURE_AT = 1_000
const REFRESH_AT = INITIAL_CAPTURE_AT + 10_000
const START = '\0__QUIRKY_LOGIN_SHELL_ENV_START__\0'
const END = '\0__QUIRKY_LOGIN_SHELL_ENV_END__\0'

function nextShellProbe() {
  const started = Promise.withResolvers<number>()
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn()
  })
  spawnProcessMock.mockImplementationOnce(() => {
    started.resolve(Date.now())
    return child
  })

  const close = (output: string): void => {
    child.stdout.emit('data', Buffer.from(output))
    child.emit('close')
  }
  return {
    startedAt: started.promise,
    capture: (path: string) => close(`${START}PATH=${path}\0${END}`),
    refuse: () => close(`${START}PATH=/fixture/partial\0`),
    unavailable: () => child.emit('error', new Error('Fixture shell unavailable')),
    kill: child.kill
  }
}

it('keeps configured proxy aliases from masking an explicit agent proxy', async () => {
  const resolvers = createStructuredAgentEnvironmentResolvers({
    resolveEnvironment: async () => ({ PATH: '/bin' }),
    resolveAgentLaunchEnv: (agent) =>
      structuredAgentProxyOverlay(
        {
          httpProxyUrl: 'http://proxy.example:3128',
          httpProxyBypassRules: 'localhost;example.test'
        },
        agent === 'codex' ? { HTTPS_PROXY: 'http://override.example:8080' } : {}
      )
  })
  expect(await resolvers.resolveAgentEnvironment('codex')).toMatchObject({
    HTTP_PROXY: 'http://proxy.example:3128',
    HTTPS_PROXY: 'http://override.example:8080',
    https_proxy: 'http://override.example:8080',
    NO_PROXY: 'localhost,example.test'
  })
  expect(await resolvers.resolveAgentEnvironment('claude')).toMatchObject({
    HTTPS_PROXY: 'http://proxy.example:3128'
  })
})

const shellEnv = {
  PATH: '/shell/bin',
  LANG: 'en_US.UTF-8',
  SSH_AUTH_SOCK: '/tmp/agent.sock',
  CODEX_LB_API_KEY: 'lb-key',
  ANTHROPIC_API_KEY: 'shell-key',
  CLAUDE_CONFIG_DIR: '/shell/claude',
  UNSET: undefined
}

const processEnv = { PATH: '/quirky/bin', HOME: '/home/me', QUIRKY_USER_DATA_PATH: '/quirky' }

describe('structuredAgentBaseEnvironment', () => {
  it('is the whole shell snapshot, and nothing else, when inheriting all', () => {
    expect(
      structuredAgentBaseEnvironment({
        shellEnv,
        policy: INHERIT_ALL,
        processEnv,
        platform: 'darwin'
      })
    ).toEqual({
      PATH: '/shell/bin',
      LANG: 'en_US.UTF-8',
      SSH_AUTH_SOCK: '/tmp/agent.sock',
      CODEX_LB_API_KEY: 'lb-key',
      ANTHROPIC_API_KEY: 'shell-key',
      CLAUDE_CONFIG_DIR: '/shell/claude'
    })
  })

  it('passes only the baseline and listed shell names over Quirky env when off', () => {
    expect(
      structuredAgentBaseEnvironment({
        shellEnv,
        policy: { inheritAll: false, names: ['CODEX_LB_API_KEY'] },
        processEnv,
        platform: 'darwin'
      })
    ).toEqual({
      PATH: '/shell/bin',
      HOME: '/home/me',
      QUIRKY_USER_DATA_PATH: '/quirky',
      LANG: 'en_US.UTF-8',
      SSH_AUTH_SOCK: '/tmp/agent.sock',
      CODEX_LB_API_KEY: 'lb-key'
    })
  })
})

describe.skipIf(process.platform === 'win32')('login-shell snapshot lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(INITIAL_CAPTURE_AT)
  })

  afterEach(() => {
    vi.runOnlyPendingTimers()
    vi.useRealTimers()
    spawnProcessMock.mockReset()
    loginShell.resetLoginShellEnvironmentCacheForTests()
  })

  it.each(['refuse', 'unavailable'] as const)(
    'keeps the last good snapshot through a later %s probe and publishes recovery',
    async (failure) => {
      const first = nextShellProbe()
      const resolvers = createStructuredAgentEnvironmentResolvers({
        resolveShellEnvironmentPolicy: () => INHERIT_ALL
      })

      expect(await first.startedAt).toBe(INITIAL_CAPTURE_AT)
      first.capture('/profile/A')
      expect(await resolvers.resolveBaseEnvironment()).toEqual({ PATH: '/profile/A' })

      const failed = nextShellProbe()
      vi.setSystemTime(REFRESH_AT)
      expect(await resolvers.resolveBaseEnvironment()).toEqual({ PATH: '/profile/A' })
      expect(await failed.startedAt).toBe(REFRESH_AT)
      const failureResult = loginShell.captureLoginShellEnvironment({ startedAfter: REFRESH_AT })
      failed[failure]()
      expect(await failureResult).toEqual({ status: 'fallback', env: fallbackEnv })
      expect(await resolvers.resolveBaseEnvironment()).toEqual({ PATH: '/profile/A' })

      const recovered = nextShellProbe()
      const recoveryAt = REFRESH_AT + 10_000
      vi.setSystemTime(recoveryAt)
      expect(await resolvers.resolveBaseEnvironment()).toEqual({ PATH: '/profile/A' })
      expect(await recovered.startedAt).toBe(recoveryAt)
      const recoveryResult = loginShell.captureLoginShellEnvironment({ startedAfter: recoveryAt })
      recovered.capture('/profile/B')
      expect(await recoveryResult).toEqual({ status: 'captured', env: { PATH: '/profile/B' } })
      expect(await resolvers.resolveBaseEnvironment()).toEqual({ PATH: '/profile/B' })
      expect(spawnProcessMock).toHaveBeenCalledTimes(3)
    }
  )

  it('shares the login-shell run an earlier reader started instead of running the shell again', async () => {
    const first = nextShellProbe()
    const early = loginShell.resolveLoginShellEnvironment()
    expect(await first.startedAt).toBe(INITIAL_CAPTURE_AT)

    const resolvers = createStructuredAgentEnvironmentResolvers({
      resolveShellEnvironmentPolicy: () => INHERIT_ALL
    })
    const runtime = resolvers.resolveBaseEnvironment()
    first.capture('/profile/bin')
    expect(await early).toEqual({ PATH: '/profile/bin' })
    expect(await runtime).toEqual({ PATH: '/profile/bin' })
    expect(spawnProcessMock).toHaveBeenCalledOnce()
  })

  it.each(['before', 'after'] as const)(
    'retries a launch on a fresh probe when the pre-install probe finishes %s it',
    async (staleCompletion) => {
      const first = nextShellProbe()
      const resolvers = createStructuredAgentEnvironmentResolvers({
        resolveShellEnvironmentPolicy: () => INHERIT_ALL
      })
      expect(await first.startedAt).toBe(INITIAL_CAPTURE_AT)
      first.capture('/old')
      expect((await resolvers.resolveBaseEnvironment()).PATH).toBe('/old')

      const stale = nextShellProbe()
      vi.setSystemTime(REFRESH_AT)
      expect((await resolvers.resolveBaseEnvironment()).PATH).toBe('/old')
      expect(await stale.startedAt).toBe(REFRESH_AT)
      const staleResult = loginShell.captureLoginShellEnvironment({ startedAfter: REFRESH_AT })

      const fresh = nextShellProbe()
      const lookupAt = REFRESH_AT + 1
      vi.setSystemTime(lookupAt)
      const resolve = vi.fn(async () => {
        const { PATH } = await resolvers.resolveBaseEnvironment()
        return { command: PATH === '/installed' ? '/installed/agent' : 'agent', PATH }
      })
      const launch = resolveAgainAfterRefreshOnMissingProgram(
        resolve,
        resolvers.refreshAfterMissingProgram,
        { env: ({ PATH }) => ({ PATH }) }
      )

      expect(await fresh.startedAt).toBe(lookupAt)
      if (staleCompletion === 'before') {
        stale.capture('/old')
        expect((await staleResult).env.PATH).toBe('/old')
        expect((await resolvers.resolveBaseEnvironment()).PATH).toBe('/old')
      }
      expect(resolve).toHaveBeenCalledOnce()
      fresh.capture('/installed')
      expect(await launch).toEqual({ command: '/installed/agent', PATH: '/installed' })
      if (staleCompletion === 'after') {
        stale.capture('/old')
        expect((await staleResult).env.PATH).toBe('/old')
      }
      expect((await resolvers.resolveBaseEnvironment()).PATH).toBe('/installed')
      expect(resolve).toHaveBeenCalledTimes(2)
      expect(spawnProcessMock).toHaveBeenCalledTimes(3)
    }
  )

  it('holds a miss for at most one shell timeout when the login shell hangs, keeping the snapshot', async () => {
    const first = nextShellProbe()
    const resolvers = createStructuredAgentEnvironmentResolvers({
      resolveShellEnvironmentPolicy: () => INHERIT_ALL
    })
    expect(await first.startedAt).toBe(INITIAL_CAPTURE_AT)
    first.capture('/profile/A')
    expect(await resolvers.resolveBaseEnvironment()).toEqual({ PATH: '/profile/A' })

    const hung = nextShellProbe()
    const lookupAt = INITIAL_CAPTURE_AT + 1
    vi.setSystemTime(lookupAt)
    let released = false
    const miss = resolvers.refreshAfterMissingProgram(lookupAt).then(() => {
      released = true
    })
    expect(await hung.startedAt).toBe(lookupAt)
    await vi.advanceTimersByTimeAsync(4_999)
    expect(released).toBe(false)
    expect(hung.kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(released).toBe(true)
    await miss
    expect(hung.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
    expect(await resolvers.resolveBaseEnvironment()).toEqual({ PATH: '/profile/A' })
    expect(spawnProcessMock).toHaveBeenCalledTimes(2)
  })
})

describe('createStructuredAgentEnvironmentResolvers', () => {
  it('rereads settings on every acquisition while the shell env is read once', async () => {
    let overlay = 'A'
    const resolveEnvironment = vi.fn(async () => ({ PATH: '/shell/A' }))
    const resolvers = createStructuredAgentEnvironmentResolvers({
      resolveEnvironment,
      resolveShellEnvironmentPolicy: () => INHERIT_ALL,
      resolveAgentLaunchEnv: () => ({ CURRENT_SETTING: overlay })
    })
    expect(await resolvers.resolveAgentEnvironment('codex')).toEqual({
      PATH: '/shell/A',
      CURRENT_SETTING: 'A'
    })
    overlay = 'B'
    expect(await resolvers.resolveAgentEnvironment('codex')).toEqual({
      PATH: '/shell/A',
      CURRENT_SETTING: 'B'
    })
    expect(resolveEnvironment).toHaveBeenCalledOnce()
  })

  it("gives every agent the same base, with each agent's own overlay on it", async () => {
    const resolvers = createStructuredAgentEnvironmentResolvers({
      resolveEnvironment: async () => ({ PATH: '/shell/bin', SHELL_ONLY: '1' }),
      resolveShellEnvironmentPolicy: () => INHERIT_ALL,
      resolveAgentLaunchEnv: (agent): Record<string, string> =>
        agent === 'codex' ? { CODEX_PROFILE: 'p' } : {}
    })
    expect(await resolvers.resolveBaseEnvironment()).toEqual({
      PATH: '/shell/bin',
      SHELL_ONLY: '1'
    })
    expect(await resolvers.resolveAgentEnvironment('claude')).toEqual({
      PATH: '/shell/bin',
      SHELL_ONLY: '1'
    })
    expect(await resolvers.resolveAgentEnvironment('codex')).toEqual({
      PATH: '/shell/bin',
      SHELL_ONLY: '1',
      CODEX_PROFILE: 'p'
    })
  })
})
