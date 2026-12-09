import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ProcessResult, ProcessSpec } from '@quirky/process-host/process-spec'
import { NODE_RUNTIME_PIN } from '../../shared/node-runtime-pin'
import {
  QUIRKYD_STARTUP_PREFLIGHT_FLAG,
  type QuirkydPreflightRuntimeIdentity
} from '../../shared/quirkyd-profile-preflight'
import { QuirkydBundledRuntimeError } from './quirkyd-bundled-runtime'
import type * as BundledRuntime from './quirkyd-bundled-runtime'
import { resolveQuirkydExitCode } from './quirkyd-exit-code'
import {
  preflightBundledQuirkydStartup,
  runQuirkydProfilePreflight
} from './quirkyd-profile-preflight'

const fixture = vi.hoisted(() => ({
  identity: vi.fn(),
  readVersion: vi.fn(),
  sql: vi.fn(),
  native: vi.fn(),
  bundled: vi.fn<(directory: string) => boolean>(),
  run: vi.fn<(spec: ProcessSpec) => Promise<ProcessResult>>()
}))
vi.mock('./quirkyd-bundled-runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof BundledRuntime>()),
  isRunningAsBundledQuirkydRuntime: fixture.bundled,
  resolveBundledQuirkydSlot: () => '/slot'
}))
vi.mock('./quirkyd-artifact-identity', () => ({ readQuirkydArtifactIdentity: fixture.identity }))
vi.mock('node:fs/promises', () => ({ readFile: fixture.readVersion }))
vi.mock('../persistence/profile-state/profile-state-runtime-preflight', () => ({
  preflightProfileStateRuntime: fixture.sql
}))
vi.mock('./quirkyd-runtime-native-preflight', () => ({
  preflightQuirkydNativeRuntime: fixture.native
}))
vi.mock('@quirky/process-host', () => ({ runProcess: fixture.run }))

const identity = '0.1.0+aaaaaaaaaaaa'
const nonce = '743bf9c8-2e58-4c79-a0ac-52c8d3e8e103'

function readyResult(
  challenge: string | undefined,
  runtime: QuirkydPreflightRuntimeIdentity = {
    runtime: 'node',
    runtimeVersion: NODE_RUNTIME_PIN.version
  }
): ProcessResult {
  return {
    code: 0,
    signal: null,
    timedOut: false,
    stderr: '',
    stdout: JSON.stringify({
      type: 'quirky_profile_state_ready',
      nonce: challenge,
      ...runtime,
      artifactVersion: identity,
      sqliteVersion: '3.53.2',
      revision: 1
    })
  }
}

beforeEach(() => {
  vi.spyOn(process, 'versions', 'get').mockReturnValue({
    ...process.versions,
    node: NODE_RUNTIME_PIN.version
  })
  fixture.bundled.mockReturnValue(true)
  fixture.identity.mockResolvedValue(identity)
  fixture.readVersion.mockResolvedValue(`${identity}\n`)
  fixture.sql.mockResolvedValue({ sqliteVersion: '3.53.2', revision: 1 })
  fixture.native.mockResolvedValue(undefined)
  fixture.run.mockImplementation(async (spec) => readyResult(spec.args?.[2]))
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

describe('bundled Quirky startup readiness', () => {
  it.each(['win32', 'darwin', 'linux'] as const)(
    'isolates native process state in the exact bundled %s executable',
    async (platform) => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
      await preflightBundledQuirkydStartup()
      expect(fixture.bundled).toHaveBeenCalledWith('/slot')
      expect(fixture.run).toHaveBeenCalledOnce()
      expect(fixture.run).toHaveBeenCalledWith({
        program: process.execPath,
        args: [
          join('/slot', 'quirkyd-server.js'),
          QUIRKYD_STARTUP_PREFLIGHT_FLAG,
          expect.any(String)
        ],
        env: expect.objectContaining({ QUIRKY_BACKGROUND_LAUNCH: '1' }),
        timeoutMs: 90_000,
        maxOutputBytes: 64 * 1024,
        terminationBarrier: true
      })
      expect(fixture.sql).not.toHaveBeenCalled()
      expect(fixture.native).not.toHaveBeenCalled()
    }
  )

  it('reexecutes the compiled server without a script or interpreter-only environment', async () => {
    const runtime = { runtime: 'bun', runtimeVersion: '1.3.0' } as const
    vi.spyOn(process, 'versions', 'get').mockReturnValue({
      ...process.versions,
      bun: runtime.runtimeVersion
    })
    vi.spyOn(process, 'argv', 'get').mockReturnValue([process.execPath, '/$bunfs/root/quirkyd.js'])
    vi.stubEnv('BUN_BE_BUN', '1')
    vi.stubEnv('NODE_COMPILE_CACHE', '/alien/cache')
    fixture.run.mockImplementation(async (spec) => readyResult(spec.args?.[1], runtime))

    await preflightBundledQuirkydStartup()
    const spec = fixture.run.mock.calls[0]?.[0]
    expect(spec?.args).toEqual([QUIRKYD_STARTUP_PREFLIGHT_FLAG, expect.any(String)])
    expect(spec?.env).not.toHaveProperty('BUN_BE_BUN')
    expect(spec?.env).not.toHaveProperty('NODE_COMPILE_CACHE')

    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    await runQuirkydProfilePreflight(nonce, { nativeFeatures: false })
    expect(JSON.parse(String(output.mock.calls[0]?.[0]))).toEqual(
      JSON.parse(readyResult(nonce, runtime).stdout)
    )
  })

  it('leaves an unpackaged or host-Node start on its existing readiness path', async () => {
    fixture.bundled.mockReturnValue(false)
    await preflightBundledQuirkydStartup()
    expect(fixture.identity).not.toHaveBeenCalled()
    expect(fixture.run).not.toHaveBeenCalled()
  })

  it('hashes installed bytes only in the isolated child', async () => {
    await preflightBundledQuirkydStartup()
    expect(fixture.identity).not.toHaveBeenCalled()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await runQuirkydProfilePreflight(nonce, { nativeFeatures: false })
    expect(fixture.identity).toHaveBeenCalledOnce()
  })

  it.each(['missing artifact', 'corrupt build target'])(
    'classifies %s as a configuration fault before testing SQLite',
    async (message) => {
      fixture.identity.mockRejectedValue(new Error(message))
      const failure = await runQuirkydProfilePreflight(nonce).catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(QuirkydBundledRuntimeError)
      expect(resolveQuirkydExitCode(failure)).toBe(78)
      expect(fixture.sql).not.toHaveBeenCalled()
    }
  )

  it('classifies changed artifact bytes as configuration faults on normal startup', async () => {
    fixture.readVersion.mockResolvedValue('0.1.0+bbbbbbbbbbbb')
    await expect(preflightBundledQuirkydStartup()).rejects.toThrow(QuirkydBundledRuntimeError)
  })

  it.each([undefined, 'broken-version'])(
    'classifies an unreadable or malformed version marker as configuration: %s',
    async (version) => {
      if (version === undefined) {
        fixture.readVersion.mockRejectedValue(new Error('ENOENT'))
      } else {
        fixture.readVersion.mockResolvedValue(version)
      }
      await expect(preflightBundledQuirkydStartup()).rejects.toThrow(QuirkydBundledRuntimeError)
      expect(fixture.run).not.toHaveBeenCalled()
    }
  )

  it('awaits probe termination before permitting server startup', async () => {
    const exit = Promise.withResolvers<ProcessResult>()
    fixture.run.mockReturnValue(exit.promise)
    let admitted = false
    const startup = preflightBundledQuirkydStartup().then(() => {
      admitted = true
    })
    await vi.waitFor(() => expect(fixture.run).toHaveBeenCalledOnce())
    expect(admitted).toBe(false)
    exit.resolve(readyResult(fixture.run.mock.calls[0]?.[0].args?.[2]))
    await startup
    expect(admitted).toBe(true)
  })

  it.each([{ code: 78 }, { timedOut: true }, { outputTruncated: true }])(
    'refuses a failed child even if it emitted a valid readiness reply: %j',
    async (failure) => {
      fixture.run.mockImplementation(async (spec) => ({
        ...readyResult(spec.args?.[2]),
        ...failure,
        stderr: 'native probe failed'
      }))
      await expect(preflightBundledQuirkydStartup()).rejects.toThrow('native probe failed')
    }
  )

  it('preserves configuration exit status from the isolated child', async () => {
    fixture.run.mockImplementation(async (spec) => ({ ...readyResult(spec.args?.[2]), code: 78 }))
    const failure = await preflightBundledQuirkydStartup().catch((error: unknown) => error)
    expect(resolveQuirkydExitCode(failure)).toBe(78)
  })

  it('keeps transient SQLite readiness failures retryable', async () => {
    fixture.sql.mockRejectedValue(new Error('SQLITE_BUSY'))
    const failure = await runQuirkydProfilePreflight(nonce).catch((error: unknown) => error)
    expect(resolveQuirkydExitCode(failure)).toBe(1)
  })

  it('leaves optional native probes to runtime health on normal startup', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await runQuirkydProfilePreflight(nonce, { nativeFeatures: false })
    expect(fixture.sql).toHaveBeenCalledOnce()
    expect(fixture.native).toHaveBeenCalledWith({ nativeFeatures: false })
  })

  it('rejects stale output from a different challenge', async () => {
    fixture.run.mockResolvedValue(readyResult(nonce))
    await expect(preflightBundledQuirkydStartup()).rejects.toThrow('invalid readiness identity')
  })

  it('rechecks the child artifact identity against the verified installed version', async () => {
    fixture.run.mockImplementation(async (spec) => {
      const result = readyResult(spec.args?.[2])
      return { ...result, stdout: result.stdout.replace(identity, '0.1.0+bbbbbbbbbbbb') }
    })
    await expect(preflightBundledQuirkydStartup()).rejects.toThrow('invalid readiness identity')
  })

  it('runs disposable probes directly in the command child without recursive spawning', async () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    await runQuirkydProfilePreflight(nonce)
    expect(fixture.sql).toHaveBeenCalledOnce()
    expect(fixture.native).toHaveBeenCalledOnce()
    expect(fixture.run).not.toHaveBeenCalled()
    expect(output).toHaveBeenCalledWith(readyResult(nonce).stdout)
  })
})
