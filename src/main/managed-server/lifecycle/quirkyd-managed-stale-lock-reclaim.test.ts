import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as RuntimeMaintenanceModule from '../../ssh/quirkyd-runtime-maintenance'
import { getRemoteHostPlatform, type RemoteHostPlatform } from '../../ssh/ssh-remote-platform'
import { sshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@quirky/process-host'
import { quotePosixShell } from '../../../shared/shell-argument-quoting'
import { QUIRKYD_INSTALL_MODEL } from '../install/remote-install-model'
import { computeRemoteInstallDir } from '../install/remote-versioned-install'

const mocks = vi.hoisted(() => {
  const host: { current: RemoteHostPlatform | null } = { current: null }
  const home = { current: '/home/dev' }
  return { host, home, exec: vi.fn(), wake: vi.fn(), rebuild: vi.fn(async () => {}) }
})

vi.mock('../../ssh/quirkyd-runtime-maintenance', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeMaintenanceModule>()),
  withManagedQuirkydLifecycle: (
    _path: string,
    _selector: string,
    run: (managed: unknown) => Promise<unknown>
  ) => run({ environment: { id: 'env-1' }, deployment: { remotePort: 7777 } })
}))
vi.mock('./quirkyd-managed-runtime-context', () => ({
  resolveLinkedQuirkydContext: async () => ({ host: mocks.host.current }),
  managedQuirkydSlot: () => ({
    host: mocks.host.current,
    remoteHome: mocks.home.current,
    userDataDir: '/home/dev/.quirky'
  })
}))
vi.mock('../activation/quirkyd-activation-lock', () => ({
  withQuirkydActivationLock: (_slot: unknown, run: () => Promise<unknown>) => run()
}))
vi.mock('../activation/quirkyd-activation-record-store', () => ({
  readQuirkydActivationRecord: async () => ({ active: '1.0.0' })
}))
vi.mock('./quirkyd-managed-wake', () => ({ wakeStoppedManagedQuirkyd: mocks.wake }))
vi.mock('./quirkyd-managed-tunnel', () => ({ rebuildQuirkydManagedTunnel: mocks.rebuild }))
vi.mock('../install/quirkyd-remote-runtime-control', () => ({ execQuirkydRemote: mocks.exec }))

const { runManagedQuirkydStaleLockReclaim } = await import('./quirkyd-managed-stale-lock-reclaim')

const evidence = {
  pid: 41,
  host: 'box',
  bootId: 'b1',
  currentBootId: 'b2',
  ageMinutes: 90,
  nonce: 'n-1'
}
// What quirkyd adds to a status line beyond the fields every answer carries.
type AnswerExtras = { exitCode?: number; evidence?: typeof evidence }

const answer = (status: string, extra: AnswerExtras = {}) =>
  JSON.stringify({ status, lockPath: '/home/dev/.quirky/quirkyd.lock', message: status, ...extra })

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.home.current = '/home/dev'
  mocks.host.current = getRemoteHostPlatform('linux-x64')
  mocks.wake.mockResolvedValue({ outcome: 'started', readiness: {} })
  mocks.rebuild.mockResolvedValue(undefined)
})

describe('runManagedQuirkydStaleLockReclaim', () => {
  it('reads the dry run’s evidence from the command’s exit-2 output', async () => {
    mocks.exec.mockRejectedValue(
      sshCommandExitError('quirkyd', 2, `${answer('eligible', { exitCode: 2, evidence })}\n`)
    )
    await expect(runManagedQuirkydStaleLockReclaim('/u', 'env-1', { yes: false })).resolves.toEqual(
      {
        status: 'eligible',
        lockPath: '/home/dev/.quirky/quirkyd.lock',
        message: 'eligible',
        evidence
      }
    )
    const command: string = mocks.exec.mock.calls[0][1]
    expect(command).toContain("--reclaim-stale-lock --data-root '/home/dev/.quirky' --json")
    expect(command).not.toContain('--yes')
    // Only the slot gate names the pin; a dry run passes no nonce to quirkyd.
    expect(command.split('--expect-nonce')).toHaveLength(2)
    expect(mocks.wake).not.toHaveBeenCalled()
  })

  it('never guesses from an quirkyd that answers without JSON', async () => {
    mocks.exec.mockRejectedValue(sshCommandExitError('quirkyd', 1, 'Error: lock held'))
    const result = await runManagedQuirkydStaleLockReclaim('/u', 'env-1', {
      yes: true,
      expectNonce: 'n-1'
    })
    // The slot supports the command, so nothing here argues for deleting the lock by hand.
    expect(result).toEqual({ status: 'no-answer', message: expect.any(String) })
    expect(mocks.wake).not.toHaveBeenCalled()
  })

  it('keeps the reclaimed result when the wake throws after the lock is gone', async () => {
    mocks.wake.mockRejectedValue(new Error('readiness timed out'))
    mocks.exec.mockResolvedValue(`${answer('reclaimed', { exitCode: 0, evidence })}\n`)
    const result = await runManagedQuirkydStaleLockReclaim('/u', 'env-1', {
      yes: true,
      expectNonce: 'n-1'
    })
    expect(result).toMatchObject({
      status: 'reclaimed',
      environmentId: 'env-1',
      evidence,
      notRestarted: expect.stringContaining('readiness timed out')
    })
  })

  it('reports a started server as restarted even when its forward could not follow it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    mocks.rebuild.mockRejectedValue(new Error('forward refused'))
    mocks.exec.mockResolvedValue(`${answer('reclaimed', { exitCode: 0, evidence })}\n`)
    const result = await runManagedQuirkydStaleLockReclaim('/u', 'env-1', {
      yes: true,
      expectNonce: 'n-1'
    })
    expect(result).toMatchObject({ status: 'reclaimed', evidence })
    expect(result).not.toHaveProperty('notRestarted')
  })

  it('reads a status a newer quirkyd added as no answer', async () => {
    mocks.exec.mockRejectedValue(sshCommandExitError('quirkyd', 5, `${answer('deferred')}\n`))
    const result = await runManagedQuirkydStaleLockReclaim('/u', 'env-1', { yes: false })
    expect(result.status).toBe('no-answer')
  })

  it('names the lock to delete by hand only for a slot without the command', async () => {
    mocks.exec.mockResolvedValue('QUIRKY_STALE_LOCK_RECLAIM_UNSUPPORTED\n')
    const result = await runManagedQuirkydStaleLockReclaim('/u', 'env-1', { yes: false })
    expect(result).toMatchObject({
      status: 'unsupported',
      lockPath: '/home/dev/.quirky/quirkyd.lock'
    })
  })

  it('runs nothing on a host whose starts never refuse a shared-home lock', async () => {
    mocks.host.current = getRemoteHostPlatform('darwin-arm64')
    const result = await runManagedQuirkydStaleLockReclaim('/u', 'env-1', {
      yes: true,
      expectNonce: 'n-1'
    })
    expect(result.status).toBe('unsupported')
    expect(mocks.exec).not.toHaveBeenCalled()
  })

  it('starts the server again once the confirmed reclaim cleared the lock', async () => {
    mocks.exec.mockResolvedValue(`${answer('reclaimed', { exitCode: 0, evidence })}\n`)
    const result = await runManagedQuirkydStaleLockReclaim('/u', 'env-1', {
      yes: true,
      expectNonce: 'n-1'
    })
    expect(mocks.exec.mock.calls[0][1]).toContain("--json --expect-nonce 'n-1' --yes")
    expect(result).toMatchObject({ status: 'reclaimed', environmentId: 'env-1', evidence })
    expect(result).not.toHaveProperty('notRestarted')
    expect(mocks.wake).toHaveBeenCalledOnce()
    expect(mocks.rebuild).toHaveBeenCalledWith('/u', 'env-1')
  })

  // Runs the real command in a shell against a slot whose runtime records any invocation.
  // The fake runtime prints nothing, which a slot that runs the command reports as no answer.
  it.skipIf(process.platform === 'win32').each([
    // A build with the reclaim but not the nonce pin must never be confirmed from here.
    [
      'never starts an quirkyd that has the reclaim but not the pin',
      'argv[2] === "--reclaim-stale-lock"',
      false,
      { status: 'unsupported', reclaimWithoutPin: true }
    ],
    [
      'never starts an quirkyd without the reclaim',
      'quirkyd server',
      false,
      { status: 'unsupported', lockPath: expect.stringContaining('quirkyd.lock') }
    ],
    [
      'runs the slot that names the pin',
      '"--reclaim-stale-lock" "--expect-nonce"',
      true,
      { status: 'no-answer' }
    ]
  ])('%s', async (_case, bundle, invoked, expected) => {
    const home = mkdtempSync(join(tmpdir(), 'quirkyd-reclaim-gate-'))
    roots.push(home)
    mocks.home.current = home
    const slotDir = computeRemoteInstallDir(QUIRKYD_INSTALL_MODEL, home, '1.0.0')
    mkdirSync(slotDir, { recursive: true })
    writeFileSync(join(slotDir, 'quirkyd-server.js'), bundle)
    writeFileSync(join(slotDir, '.build-target'), 'linux-x64')
    const runtime = join(slotDir, 'bun-runtime')
    writeFileSync(runtime, `#!/bin/sh\ntouch ${quotePosixShell(join(home, 'invoked'))}\n`)
    chmodSync(runtime, 0o755)
    mocks.exec.mockImplementation(async (_slot: unknown, command: string) => {
      const { stdout } = await runProcess({ program: '/bin/sh', args: ['-c', command] })
      return stdout
    })
    const result = await runManagedQuirkydStaleLockReclaim('/u', 'env-1', {
      yes: true,
      expectNonce: 'n-1'
    })
    expect(result).toMatchObject(expected)
    expect(existsSync(join(home, 'invoked'))).toBe(invoked)
  })
})
