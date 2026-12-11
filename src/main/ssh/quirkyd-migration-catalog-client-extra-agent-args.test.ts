import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QUIRKYD_MIGRATION_MANIFEST_VERSION } from '../../shared/quirkyd-migration/quirkyd-migration-manifest-validation'
import type { QuirkydMigrationManifest } from '../../shared/quirkyd-migration/quirkyd-migration-manifest'
import { computeQuirkydMigrationManifestSha256 } from '../quirkyd/quirkyd-migration-manifest-digest'
import { DORMANT_AUTOMATION } from '../persistence-quirkyd-migration-catalog-fixture'
import { encodePairingOffer, PAIRING_OFFER_VERSION } from '../../shared/pairing'
import { AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY } from '../../shared/protocol-version'
import { AUTOMATION_SETUP_APPROVAL_RUNTIME_CAPABILITY } from '../../shared/automation-runtime-capabilities'
import {
  QUIRKYD_MIGRATION_ENABLED_SCHEDULES_RUNTIME_CAPABILITY,
  QUIRKYD_MIGRATION_SETUP_REVIEW_RUNTIME_CAPABILITY
} from '../../shared/quirkyd-runtime-capabilities'
import { NO_SHARED_SETUP_APPROVAL_HASH } from '../../shared/quirky-hook-setup-config'

const sendRequest = vi.hoisted(() => vi.fn())
const status = vi.hoisted(() => ({ capabilities: ['quirkyd.migration-catalog.v1'] }))
// Runs the status preflight, then hands the request to the old single-call shape the cases assert.
vi.mock('../../shared/remote-runtime-client', () => ({
  sendRemoteRuntimeRequestWithStatusPreflight: async (
    pairing: unknown,
    method: string,
    params: unknown,
    timeoutMs: number,
    validate: (response: unknown) => void,
    envelope: unknown,
    capabilities: unknown,
    signal: unknown
  ) => {
    validate({
      ok: true,
      _meta: { runtimeId: 'runtime' },
      result: { capabilities: status.capabilities }
    })
    return sendRequest(pairing, method, params, timeoutMs, envelope, signal, capabilities)
  }
}))

const {
  abortRemoteQuirkydMigrationCatalog,
  commitRemoteQuirkydMigrationCatalog,
  readRemoteQuirkydMigrationCatalogState,
  stageRemoteQuirkydMigrationCatalog
} = await import('./quirkyd-migration-catalog-client')

function manifest(
  extraAgentArgs?: string,
  approvedSetupHash?: string,
  enabled = false
): QuirkydMigrationManifest {
  const unsigned = {
    version: QUIRKYD_MIGRATION_MANIFEST_VERSION,
    migrationId: 'migration-1',
    createdAt: '2026-08-30T12:00:00.000Z',
    source: {
      sshTargetId: 'ssh-prod',
      sshTargetGeneration: 7,
      targetLabel: 'Production'
    },
    payload: {
      repositories: [],
      projectGroups: [],
      folderWorkspaces: [],
      dormantState: {
        version: 1 as const,
        worktreeMeta: [],
        worktreeLineage: [],
        workspaceLineage: [],
        sparsePresets: [],
        retiredWorktreeNames: [],
        retiredWorktreeNamespaces: [],
        automations: [
          {
            ...DORMANT_AUTOMATION,
            ...(enabled ? { enabled, scheduleLaunchPolicy: 'terminal:default:stock:empty' } : {}),
            ...(extraAgentArgs ? { extraAgentArgs } : {}),
            ...(approvedSetupHash ? { setupDecision: 'run' as const, approvedSetupHash } : {})
          }
        ]
      }
    }
  }
  return { ...unsigned, manifestSha256: computeQuirkydMigrationManifestSha256(unsigned) }
}

const pairingCode = encodePairingOffer({
  v: PAIRING_OFFER_VERSION,
  endpoint: 'ws://127.0.0.1:46768/runtime',
  deviceToken: 'device-token',
  publicKeyB64: 'public-key',
  pairedDeviceId: 'paired-desktop'
})

beforeEach(() => {
  vi.clearAllMocks()
  status.capabilities = ['quirkyd.migration-catalog.v1']
})

describe('quirkyd migration of automations with extra agent args', () => {
  it.each([stageRemoteQuirkydMigrationCatalog, commitRemoteQuirkydMigrationCatalog])(
    'refuses a destination without the capability before sending',
    async (request) => {
      await expect(request(pairingCode, manifest('--model opus'))).rejects.toThrow(
        'quirkyd_migration_destination_extra_agent_args_unsupported'
      )
      expect(sendRequest).not.toHaveBeenCalled()
    }
  )

  it('still reads state and aborts on such a destination', async () => {
    sendRequest.mockResolvedValue({ ok: false, error: { code: 'x', message: 'stop' } })
    for (const request of [
      readRemoteQuirkydMigrationCatalogState,
      abortRemoteQuirkydMigrationCatalog
    ]) {
      await expect(request(pairingCode, manifest('--model opus'))).rejects.toThrow('stop')
    }
    expect(sendRequest).toHaveBeenCalledTimes(2)
  })

  it('sends when the destination advertises the capability or no automation has extras', async () => {
    sendRequest.mockResolvedValue({ ok: false, error: { code: 'x', message: 'sent' } })
    await expect(stageRemoteQuirkydMigrationCatalog(pairingCode, manifest())).rejects.toThrow(
      'sent'
    )
    status.capabilities = [...status.capabilities, AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY]
    await expect(
      stageRemoteQuirkydMigrationCatalog(pairingCode, manifest('--model opus'))
    ).rejects.toThrow('sent')
    expect(sendRequest).toHaveBeenCalledTimes(2)
  })
})

describe('quirkyd migration of automations with setup approvals', () => {
  it('blocks stage and commit against older hosts but still allows read and abort', async () => {
    const reviewed = manifest(undefined, NO_SHARED_SETUP_APPROVAL_HASH)
    status.capabilities.push(AUTOMATION_SETUP_APPROVAL_RUNTIME_CAPABILITY)
    for (const request of [
      stageRemoteQuirkydMigrationCatalog,
      commitRemoteQuirkydMigrationCatalog
    ]) {
      await expect(request(pairingCode, reviewed)).rejects.toThrow(
        'quirkyd_migration_destination_setup_approval_unsupported'
      )
    }
    expect(sendRequest).not.toHaveBeenCalled()
    sendRequest.mockResolvedValue({ ok: false, error: { code: 'x', message: 'sent' } })
    for (const request of [
      readRemoteQuirkydMigrationCatalogState,
      abortRemoteQuirkydMigrationCatalog
    ]) {
      await expect(request(pairingCode, reviewed)).rejects.toThrow('sent')
    }
    status.capabilities.push(QUIRKYD_MIGRATION_SETUP_REVIEW_RUNTIME_CAPABILITY)
    await expect(stageRemoteQuirkydMigrationCatalog(pairingCode, reviewed)).rejects.toThrow('sent')
  })
})

describe('quirkyd migration of enabled schedules', () => {
  it.each([
    readRemoteQuirkydMigrationCatalogState,
    stageRemoteQuirkydMigrationCatalog,
    commitRemoteQuirkydMigrationCatalog,
    abortRemoteQuirkydMigrationCatalog
  ])('requires the enabled-schedule capability for %s', async (request) => {
    const active = manifest(undefined, undefined, true)
    await expect(request(pairingCode, active)).rejects.toThrow(
      'quirkyd_migration_enabled_schedules_unsupported'
    )
    expect(sendRequest).not.toHaveBeenCalled()
    status.capabilities.push(QUIRKYD_MIGRATION_ENABLED_SCHEDULES_RUNTIME_CAPABILITY)
    sendRequest.mockResolvedValue({ ok: false, error: { code: 'fixture', message: 'sent' } })
    await expect(request(pairingCode, active)).rejects.toThrow('sent')
  })
})
