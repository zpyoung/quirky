import type { ManagedServerUpdateDeps } from './managed-server-update-check'
import { describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '../../shared/ssh-types'
import {
  QuirkydHostUnsupportedError,
  QuirkydStdioBridgeUnavailableError
} from '../quirkyd/quirkyd-host-unavailable'
import {
  resolveHostServerOnConnect,
  type HostServerOnConnectDeps
} from './ssh-host-server-on-connect'
import { hostServerDepsStub } from './ssh-host-server-on-connect-test-deps'
import { unservedHostServerMessage, unservedServerStatus } from './ssh-host-unserved-status'
import { SshMacArchitectureUnsupportedError } from './ssh-remote-platform'
import { sshHostServerSetupRemedy } from '../../shared/ssh-host-server-setup-remedy'
import { admitSshManagedServerStatus } from '../../shared/ssh-managed-server-status-admission'

// The retry decision is read under the host's lifecycle lock, so the stub's last call answers it.
const failedBeforeOf = (autoUpdate: ManagedServerUpdateDeps['autoUpdate']) =>
  vi.mocked(autoUpdate).mock.lastCall?.[1].failedBefore()

const target: SshTarget = { id: 'ssh-1', label: 'Box', host: 'box', port: 22, username: 'me' }

const deps = hostServerDepsStub

describe('which server an SSH host runs on connect', () => {
  it('connects a converted host through its tunnel', async () => {
    const d = deps({ managedEnvironmentId: () => 'env-9' })
    await expect(resolveHostServerOnConnect(target, d)).resolves.toEqual({
      route: 'managed',
      environmentId: 'env-9'
    })
    expect(d.ensureTunnel).toHaveBeenCalledWith('env-9')
    expect(d.deploy).not.toHaveBeenCalled()
  })

  it('checks the server behind the tunnel on every connect to a converted host', async () => {
    const d = deps({ managedEnvironmentId: () => 'env-9' })
    await resolveHostServerOnConnect(target, d)
    expect(d.ensureServing).toHaveBeenCalledWith('env-9')
  })

  it('keeps a host whose stopped server could not be started managed, with the reason', async () => {
    const detail = 'quirkyd did not become ready.\nLast lines of quirkyd.log:\nboom'
    const d = deps({
      managedEnvironmentId: () => 'env-9',
      ensureServing: vi.fn(async () => ({ state: 'unverifiable' as const, detail }))
    })
    await expect(resolveHostServerOnConnect(target, d)).resolves.toEqual({
      route: 'managed',
      environmentId: 'env-9',
      serving: { state: 'unverifiable', detail }
    })
    expect(d.autoUpdate).not.toHaveBeenCalled()
  })

  it('deploys a new host after releasing any move held for a server never saved', async () => {
    const order: string[] = []
    const d = deps({
      releaseUnsavedMove: async () => void order.push('release'),
      setupRefusal: () => {
        order.push('check')
        return null
      }
    })
    await expect(resolveHostServerOnConnect(target, d)).resolves.toMatchObject({ route: 'managed' })
    expect(order).toEqual(['release', 'check'])
    expect(d.progress).toHaveBeenCalledWith(target, 'deploying')
    expect(d.deploy).toHaveBeenCalledWith(target)
  })

  it('refuses a host whose projects are still on this computer, touching nothing there', async () => {
    const d = deps({ setupRefusal: () => 'This computer still keeps projects: app.' })
    await expect(resolveHostServerOnConnect(target, d)).resolves.toEqual({
      route: 'unserved',
      reason: 'refused',
      detail: 'This computer still keeps projects: app.'
    })
    expect(d.deploy).not.toHaveBeenCalled()
    expect(d.abandonDeploy).not.toHaveBeenCalled()
  })

  it('leaves a server an unfinished move may have staged on alone, and says how to finish', async () => {
    const d = deps({ managedEnvironmentId: () => 'env-9', hasUnfinishedMove: () => true })
    const result = await resolveHostServerOnConnect(target, d)
    expect(result).toMatchObject({ route: 'unserved', reason: 'refused' })
    expect(result.route === 'unserved' && result.detail).toMatch(
      /still on this computer.*Connect once with.*newer Quirky.*forget this host’s server/
    )
    expect(d.ensureTunnel).not.toHaveBeenCalled()
    expect(d.autoUpdate).not.toHaveBeenCalled()
  })

  it('serves a host an older build marked as changed', async () => {
    const marked = {
      ...target,
      quirkydFence: { environmentId: 'env-1', sourceChangedAt: '2026-10-05T00:00:00Z' }
    }
    await expect(
      resolveHostServerOnConnect(marked, deps({ managedEnvironmentId: () => 'env-1' }))
    ).resolves.toEqual({ route: 'managed', environmentId: 'env-1' })
  })

  it('checks for an update right after pairing with a server another version runs', async () => {
    const d = deps({
      deploy: vi.fn(async () => ({
        outcome: 'already-current' as const,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the orchestrator reads only the environment id.
        environment: { id: 'env-1' } as never,
        activeVersion: '0.9'
      })),
      autoUpdate: vi.fn(async () => ({
        outcome: 'deferred' as const,
        code: 'quirkyd_update_terminals_running',
        reason: '3 terminals are running'
      }))
    })
    await expect(resolveHostServerOnConnect(target, d)).resolves.toEqual({
      route: 'managed',
      environmentId: 'env-1',
      update: { state: 'deferred', detail: '3 terminals are running' }
    })
    expect(d.autoUpdate).toHaveBeenCalledWith('env-1', expect.anything())
    expect(d.abandonDeploy).not.toHaveBeenCalled()
  })

  it('remembers why quirkyd cannot run on a host', async () => {
    const d = deps({
      deploy: async () => {
        throw new QuirkydHostUnsupportedError('Packaged quirkyd template does not support x')
      }
    })
    await expect(resolveHostServerOnConnect(target, d)).resolves.toEqual({
      route: 'unserved',
      reason: 'quirkyd_unavailable',
      detail: 'unsupported_host'
    })
    expect(d.recordUnavailable).toHaveBeenCalledWith(target, 'unsupported_host')
    expect(d.abandonDeploy).toHaveBeenCalledWith(target)

    const preflight = deps({
      deploy: async () => ({
        outcome: 'deferred' as const,
        candidateVersion: '1.0.0',
        code: 'quirkyd_candidate_preflight_failed',
        reason: 'glibc 2.17 is below the floor'
      })
    })
    await expect(resolveHostServerOnConnect(target, preflight)).resolves.toMatchObject({
      reason: 'quirkyd_unavailable'
    })
    expect(preflight.recordUnavailable).toHaveBeenCalledWith(target, 'native_preflight')
    expect(preflight.abandonDeploy).toHaveBeenCalledWith(target)

    const remembered = deps({ recordedUnavailable: () => 'unsupported_host' })
    await expect(resolveHostServerOnConnect(target, remembered)).resolves.toMatchObject({
      reason: 'quirkyd_unavailable'
    })
    expect(remembered.deploy).not.toHaveBeenCalled()
  })

  it('explains the Apple silicon requirement instead of setting up an Intel Mac', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const d = deps({
      deploy: async () => {
        throw new SshMacArchitectureUnsupportedError()
      }
    })
    const result = await resolveHostServerOnConnect(target, d)
    expect(result).toMatchObject({ route: 'unserved', reason: 'refused' })
    expect(result.route === 'unserved' && unservedHostServerMessage(result)).toContain(
      'Apple silicon Mac'
    )
    expect(d.recordUnavailable).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('touches no host when this build carries no quirkyd template', async () => {
    const d = deps({ hasTemplate: () => false })
    await expect(resolveHostServerOnConnect(target, d)).resolves.toEqual({
      route: 'unserved',
      reason: 'quirkyd_unavailable',
      detail: 'artifacts_unavailable'
    })
    expect(d.deploy).not.toHaveBeenCalled()
  })

  it('retries a transient failure on the next connect without recording it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const d = deps({
      deploy: async () => {
        throw new Error('Connection lost')
      }
    })
    await expect(resolveHostServerOnConnect(target, d)).resolves.toEqual({
      route: 'unserved',
      reason: 'failed',
      detail: 'Connection lost'
    })
    expect(d.recordUnavailable).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('publishes the code setup stopped on, so only a cause a retry clears says to retry', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const remedyFor = async (code: string) => {
      const decision = await resolveHostServerOnConnect(
        target,
        deps({
          deploy: async () => ({
            outcome: 'deferred' as const,
            candidateVersion: '1.0.0',
            code,
            reason: `host said ${code}`
          })
        })
      )
      const { managedServer } = admitSshManagedServerStatus(
        decision.route === 'unserved' ? unservedServerStatus(decision) : null
      )
      expect(managedServer).toMatchObject({ reason: 'deferred', code, detail: `host said ${code}` })
      return sshHostServerSetupRemedy(managedServer?.kind === 'relay' ? managedServer.code : '')
    }

    expect(await remedyFor('quirkyd_activation_fence_busy')).toBe('retry')
    expect(await remedyFor('quirkyd_snapshot_space_insufficient')).toBe('free-host-space')
    // Thrown errors and older hosts publish no code.
    expect(sshHostServerSetupRemedy(undefined)).toBe('retry')
    warn.mockRestore()
  })

  it('records why when even the stdio bridge cannot reach the deployed server', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const d = deps({
      deploy: vi.fn(async () => {
        throw new QuirkydStdioBridgeUnavailableError('exit 127')
      })
    })
    await expect(resolveHostServerOnConnect(target, d)).resolves.toEqual({
      route: 'unserved',
      reason: 'quirkyd_unavailable',
      detail: 'ssh_tunnel_unavailable'
    })
    expect(d.abandonDeploy).toHaveBeenCalledWith(target)
    expect(d.recordUnavailable).toHaveBeenCalledWith(target, 'ssh_tunnel_unavailable')
    warn.mockRestore()
  })

  it('keeps a managed host linked when its tunnel fails', async () => {
    const failure = new QuirkydStdioBridgeUnavailableError('exit 127')
    const d = deps({
      managedEnvironmentId: () => 'env-9',
      ensureTunnel: vi.fn(async () => {
        throw failure
      })
    })
    await expect(resolveHostServerOnConnect(target, d)).rejects.toBe(failure)
    expect(d.recordUnavailable).not.toHaveBeenCalled()
  })

  describe('updating a managed host on connect', () => {
    const managed = (overrides: Partial<HostServerOnConnectDeps>) =>
      deps({ managedEnvironmentId: () => 'env-9', ...overrides })

    it('connects without a note when the host already runs this build', async () => {
      const d = managed({})
      await expect(resolveHostServerOnConnect(target, d)).resolves.toEqual({
        route: 'managed',
        environmentId: 'env-9'
      })
      expect(failedBeforeOf(d.autoUpdate)).toBe(false)
      expect(d.progress).not.toHaveBeenCalledWith(target, 'updating')
    })

    it('updates an older idle host, showing the update in the status line', async () => {
      const d = managed({
        autoUpdate: vi.fn(async (_id, options) => {
          options.onUpdating()
          return { outcome: 'updated' as const, activeVersion: '0.1.0+b' }
        })
      })
      await expect(resolveHostServerOnConnect(target, d)).resolves.toEqual({
        route: 'managed',
        environmentId: 'env-9'
      })
      expect(d.progress).toHaveBeenCalledWith(target, 'updating')
      expect(d.recordUpdateFailure).not.toHaveBeenCalled()
    })

    it('starts a stopped server before the update counts its terminals, as after a reboot', async () => {
      const order: string[] = []
      const d = managed({
        ensureServing: vi.fn(async () => {
          order.push('start')
          return { state: 'started' as const, boundPort: null }
        }),
        // The restarted server's fresh daemon answers zero sessions, so the update goes ahead.
        autoUpdate: vi.fn(async (_id, options) => {
          order.push('update')
          options.onUpdating()
          return { outcome: 'updated' as const, activeVersion: '0.1.0+b' }
        })
      })
      await expect(resolveHostServerOnConnect(target, d)).resolves.toEqual({
        route: 'managed',
        environmentId: 'env-9'
      })
      expect(order).toEqual(['start', 'update'])
    })

    it('keeps the old version serving while terminals run, and retries on a later connect', async () => {
      const reason = '2 terminals are running on this host.'
      const d = managed({
        autoUpdate: async () => ({
          outcome: 'deferred',
          code: 'quirkyd_update_terminals_running',
          reason
        })
      })
      await expect(resolveHostServerOnConnect(target, d)).resolves.toEqual({
        route: 'managed',
        environmentId: 'env-9',
        update: { state: 'deferred', detail: reason }
      })
      expect(d.recordUpdateFailure).not.toHaveBeenCalled()
    })

    it('never downgrades a host a newer Quirky activated', async () => {
      const d = managed({
        autoUpdate: async () => ({ outcome: 'skipped', reason: 'host-newer' })
      })
      await expect(resolveHostServerOnConnect(target, d)).resolves.toEqual({
        route: 'managed',
        environmentId: 'env-9',
        update: { state: 'host-newer' }
      })
    })

    it('records a rolled-back update so the same app version does not retry it', async () => {
      const reason =
        'Candidate failed readiness. quirkyd 0.1.0+a was restarted and is serving again.'
      const failed = managed({ autoUpdate: async () => ({ outcome: 'failed', reason }) })
      await expect(resolveHostServerOnConnect(target, failed)).resolves.toMatchObject({
        route: 'managed',
        update: { state: 'failed', detail: reason }
      })
      expect(failed.recordUpdateFailure).toHaveBeenCalledWith(target, reason)

      const later = managed({
        recordedUpdateFailure: () => reason,
        autoUpdate: vi.fn(async () => ({
          outcome: 'skipped' as const,
          reason: 'failed-before' as const
        }))
      })
      await expect(resolveHostServerOnConnect(target, later)).resolves.toMatchObject({
        update: { state: 'failed', detail: reason }
      })
      expect(failedBeforeOf(later.autoUpdate)).toBe(true)
      expect(later.recordUpdateFailure).not.toHaveBeenCalled()
    })

    it('clears a recorded failure once the host runs this build', async () => {
      const d = managed({ recordedUpdateFailure: () => 'earlier' })
      await resolveHostServerOnConnect(target, d)
      expect(d.clearUpdateFailure).toHaveBeenCalledWith(target)
    })

    it('still connects when the update check itself throws', async () => {
      const d = managed({
        autoUpdate: async () => {
          throw new Error('ssh dropped')
        }
      })
      await expect(resolveHostServerOnConnect(target, d)).resolves.toEqual({
        route: 'managed',
        environmentId: 'env-9',
        update: { state: 'check-failed', detail: 'ssh dropped' }
      })
      expect(d.recordUpdateFailure).not.toHaveBeenCalled()
    })
  })
})
