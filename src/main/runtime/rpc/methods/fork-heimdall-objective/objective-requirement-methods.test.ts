import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WatcherDetail } from '../../../../../shared/fork-heimdall/fleet-types'
import {
  HEIMDALL_OBJECTIVE_REQUIREMENTS_RUNTIME_CAPABILITY,
  HEIMDALL_REQUIREMENT_VERIFICATION_RUNTIME_CAPABILITY
} from '../../../../../shared/fork-heimdall/capability'
import {
  ObjectiveRequirementsResultSchema,
  type ObjectiveRequirementsRequest
} from '../../../../../shared/fork-heimdall-objective/requirement-api'
import type { WatcherEnrollment } from '../../../../../shared/fork-heimdall/watcher-types'
import { REQUIREMENT_FIXTURE_BRIEF } from '../../../../../shared/fork-heimdall-objective/requirement-contract-fixtures'
import type { RequirementRequest } from '../../../../../shared/fork-heimdall-objective/requirement-contract'
import { RUNTIME_CAPABILITIES } from '../../../../../shared/protocol-version'
import type { RuntimeRpcResponse } from '../../../../../shared/runtime-rpc-envelope'
import type { FleetEnvironmentTransport } from '../../../../fork-heimdall/fleet-environment-transport'
import { HeimdallFleetTransport } from '../../../../fork-heimdall/fleet-transport'
import type { HeimdallKernelService } from '../../../../fork-heimdall/kernel-service'
import {
  contract,
  enrollment
} from '../../../../fork-heimdall-objective/action-executor-test-fixtures'
import {
  launchContract,
  launchWorkers,
  writeWorkspaceFile
} from '../../../../fork-heimdall-objective/launch-scenario-test-fixtures'
import { cleanupTemporaryDirectories } from '../../../../fork-heimdall-objective/objective-temp-workspace-test-fixtures'
import { recordRequirementReview } from '../../../../fork-heimdall-objective/recorded-requirement-review-test-fixtures'
import { createRequirementTrackingHost } from '../../../../fork-heimdall-objective/requirement-tracking-test-host'
import { ObjectiveDatabase } from '../../../../fork-heimdall-objective/objective-database'
import { ObjectiveStore } from '../../../../fork-heimdall-objective/objective-store'
import { QuirkyRuntimeService } from '../../../quirky-runtime'
import { eraseRpcMethods, isStreamingMethod } from '../../core'
import { bindHeimdallKernel, bindHeimdallTransport } from '../fork-heimdall/kernel-binding'
import { bindHeimdallObjectiveStore } from './objective-binding'
import { HEIMDALL_OBJECTIVE_METHODS } from './objective-detail-method'

vi.mock('electron', () => ({}))

const WATCHER_ID = 'watcher-1'
const REMOTE_TARGET = {
  watcherId: WATCHER_ID,
  connectionId: 'environment-1',
  pairingRevision: 7
} as const
const PAYLOAD = {
  ...contract,
  objectiveText: REQUIREMENT_FIXTURE_BRIEF,
  requirements: { version: 1, mode: 'enforced' as const }
}
const closing: { close?(): void; dispose?(): void }[] = []

const temporaryDirectories: string[] = []

afterEach(async () => {
  for (const item of closing.splice(0)) {
    item.dispose?.()
    item.close?.()
  }
  await cleanupTemporaryDirectories(temporaryDirectories)
})

async function callMethod(
  runtime: QuirkyRuntimeService,
  name: string,
  params: unknown,
  peer: { clientKind?: 'runtime'; clientCapabilities?: string[] }
): Promise<unknown> {
  const method = eraseRpcMethods(HEIMDALL_OBJECTIVE_METHODS).find(
    (candidate) => candidate.name === name
  )
  if (!method || isStreamingMethod(method)) {
    throw new Error(`Missing ${name}`)
  }
  return method.handler(method.params?.parse(params), { runtime, ...peer })
}

function detailOf(watcher: WatcherEnrollment): WatcherDetail {
  return {
    watcher: {
      target: { watcherId: WATCHER_ID, connectionId: null, pairingRevision: null },
      entry: {
        name: 'Export',
        enrollment: watcher,
        status: {
          watcherId: WATCHER_ID,
          enabled: true,
          state: 'watching',
          phase: 'planning',
          reason: null,
          parkReason: null,
          budget: { activeMs: 0, turns: 0, exhausted: null },
          startedAtMs: 1,
          lastSuccessfulTickAtMs: null,
          nextPulseAtMs: null
        }
      },
      ownerFence: {
        executionHostId: 'local',
        schedulerOwner: 'local_host_service',
        workspaceKey: 'local::/workspace',
        revision: 1
      },
      observedAtMs: 1,
      contact: 'live',
      readOnlyReason: null,
      capabilityNotes: [],
      paused: false
    },
    ledger: { watcherId: WATCHER_ID, entries: [] },
    traces: [],
    workers: []
  }
}

/** The runtime that owns the objective: a real store behind the real RPC methods. */
function ownerRuntime(watcher: Partial<WatcherEnrollment> = {}) {
  const database = new ObjectiveDatabase(':memory:')
  closing.push(database)
  const store = new ObjectiveStore(database)
  const runtime = new QuirkyRuntimeService(null)
  const detail = detailOf({ ...enrollment, kindPayload: PAYLOAD, ...watcher })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double of the kernel service; these methods only read the watcher's detail.
  const kernel = { detail: async () => detail } as unknown as HeimdallKernelService
  bindHeimdallKernel(runtime, kernel)
  bindHeimdallObjectiveStore(runtime, store)
  return { runtime, store }
}

/** A client paired with `owner`, over a link that only advertises `ownerCapabilities`. */
async function pairedClient(owner: QuirkyRuntimeService, ownerCapabilities: readonly string[]) {
  const respond = async (name: string, params: unknown): Promise<RuntimeRpcResponse<unknown>> => {
    const _meta = { runtimeId: 'runtime-owner' }
    if (name === 'heimdall:fleet') {
      return { id: name, ok: true, result: { entries: [], generatedAtMs: 1 }, _meta }
    }
    const result = await callMethod(owner, name, params, {
      clientKind: 'runtime',
      clientCapabilities: [...RUNTIME_CAPABILITIES]
    })
    return { id: name, ok: true, result: JSON.parse(JSON.stringify(result)), _meta }
  }
  const environments: FleetEnvironmentTransport = {
    list: () => [{ id: 'environment-1', pairingRevision: 7 }],
    availability: () => 'available',
    status: async () => ({
      id: 'status.get',
      ok: true,
      result: {
        runtimeId: 'runtime-owner',
        rendererGraphEpoch: 0,
        graphStatus: 'ready',
        authoritativeWindowId: null,
        liveTabCount: 0,
        liveLeafCount: 0,
        capabilities: [...ownerCapabilities]
      },
      _meta: { runtimeId: 'runtime-owner' }
    }),
    read: vi.fn((_identity, name, params) => respond(name, params)),
    mutate: vi.fn((_identity, name, params) => respond(name, params)),
    subscribe: async () => ({ requestId: 'sub', close: () => undefined, sendBinary: () => false })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double; the client owns no local watcher in these tests.
  const kernel = {
    subscribe: () => () => undefined,
    fleet: async () => ({ entries: [], generatedAtMs: 1 })
  } as unknown as HeimdallKernelService
  const transport = new HeimdallFleetTransport({
    kernel,
    userDataPath: () => '/unused',
    environments
  })
  closing.push(transport)
  const runtime = new QuirkyRuntimeService(null)
  bindHeimdallTransport(runtime, transport)
  await transport.fleet()
  await vi.waitFor(() => expect(environments.read).toHaveBeenCalled())
  await new Promise((resolve) => setImmediate(resolve))
  return {
    environments,
    transport,
    call: (name: string, params: unknown) => callMethod(runtime, name, params, {})
  }
}

function approvePending(store: ObjectiveStore): void {
  const pending = store.requirements.state(WATCHER_ID, PAYLOAD)?.pending
  if (!pending) {
    throw new Error('Nothing is pending')
  }
  store.requirements.approve({
    watcherId: WATCHER_ID,
    projectId: 'repo-1',
    contract: PAYLOAD,
    proposalId: pending.proposalId,
    baseRevision: pending.baseRevision,
    digest: pending.digest,
    approvalEventId: 'approval-1',
    approvedAtMs: 1
  })
}

/** An owner whose objective really ran: a reviewer checked the launch requirements and it landed. */
async function verifiedOwner() {
  const host = await createRequirementTrackingHost({
    workspace: 'folder',
    contract: launchContract('enforced'),
    temporaryDirectories,
    answer: launchWorkers({ workspacePath: () => host.target.workspacePath })
  })
  closing.push(host)
  host.approve((await host.run()).action)
  await host.run()
  const bind = () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double of the kernel service; these methods only read the watcher's detail.
    const kernel = {
      detail: async () => detailOf(host.watcher())
    } as unknown as HeimdallKernelService
    bindHeimdallKernel(host.runtime, kernel)
    bindHeimdallObjectiveStore(host.runtime, host.objectiveStore)
  }
  bind()
  return { host, bind }
}

const REMOVE_R3: RequirementRequest = {
  kind: 'edit',
  version: 1,
  baseRevision: 1,
  reason: 'The row count is not needed',
  edits: [{ op: 'remove', id: 'R3' }]
}

describe('objective requirements across paired runtimes', () => {
  it('proposes on the owning host and reads back only what was asked for', async () => {
    const owner = ownerRuntime()
    approvePending(owner.store)
    const client = await pairedClient(owner.runtime, RUNTIME_CAPABILITIES)

    await expect(
      client.call('heimdall:proposeObjectiveRequirements', {
        target: REMOTE_TARGET,
        request: REMOVE_R3
      })
    ).resolves.toMatchObject({ status: 'proposed', reducedIds: ['R3'] })
    await expect(client.call('heimdall:objectiveDetail', REMOTE_TARGET)).resolves.toMatchObject({
      requirements: { approvedRevision: 1, pending: { reducedIds: ['R3'] } }
    })
    approvePending(owner.store)

    const withheld = await client.call('heimdall:objectiveRequirements', {
      target: REMOTE_TARGET,
      filter: {},
      include: []
    })
    expect(withheld).toMatchObject({
      status: 'approved',
      references: { approvalRevision: 2, current: true }
    })
    expect(JSON.stringify(withheld)).not.toMatch(/export command|objective-text/iu)
    await expect(
      client.call('heimdall:objectiveRequirements', {
        target: REMOTE_TARGET,
        filter: { revision: 1 },
        include: ['intent']
      })
    ).resolves.toMatchObject({
      references: {
        approvalRevision: 1,
        current: false,
        entries: expect.arrayContaining([
          expect.objectContaining({ id: 'R3', state: 'approved', source: null })
        ])
      }
    })
  })

  it('tells an owner that predates the contract apart, and never sends it a promise', async () => {
    const owner = ownerRuntime()
    const client = await pairedClient(
      owner.runtime,
      RUNTIME_CAPABILITIES.filter(
        (capability) => capability !== HEIMDALL_OBJECTIVE_REQUIREMENTS_RUNTIME_CAPABILITY
      )
    )

    await expect(
      client.call('heimdall:objectiveRequirements', {
        target: REMOTE_TARGET,
        filter: {},
        include: []
      })
    ).resolves.toEqual({ status: 'unsupported', references: null })
    await expect(
      client.call('heimdall:proposeObjectiveRequirements', {
        target: REMOTE_TARGET,
        request: REMOVE_R3
      })
    ).resolves.toMatchObject({ status: 'refused', reason: 'unsupported' })
    await expect(
      client.transport.enroll(
        {
          kind: 'objective',
          repoId: 'repo-1',
          worktreeId: 'worktree-1',
          capabilities: {},
          budget: { wallClockActiveMs: null, turns: null },
          kindPayload: PAYLOAD
        },
        { connectionId: 'environment-1', pairingRevision: 7 }
      )
    ).rejects.toThrow('does not support requirement tracking')
    expect(client.environments.mutate).not.toHaveBeenCalled()
  })

  it('tells a current result from an expired one after a restart, and opens only its own', async () => {
    const { host, bind } = await verifiedOwner()
    const client = await pairedClient(host.runtime, RUNTIME_CAPABILITIES)
    const read = async (filter: ObjectiveRequirementsRequest['filter'] = {}, evidenceId?: string) =>
      ObjectiveRequirementsResultSchema.parse(
        await client.call('heimdall:objectiveRequirements', {
          target: REMOTE_TARGET,
          filter,
          include: ['verification'],
          ...(evidenceId === undefined ? {} : { evidenceId })
        })
      ).verification

    const before = await read()
    const [r1, r2] = before?.entries ?? []
    expect(r1).toMatchObject({
      id: 'R1',
      verdict: 'met',
      applicability: 'applies',
      tested: { member: { key: WATCHER_ID, host: 'local' }, environment: expect.any(String) }
    })
    // nothing about how it was proven travels until one record is asked for
    expect(JSON.stringify(before)).not.toContain('verify R1')

    await writeWorkspaceFile(host.target.workspacePath, 'src/client.mjs', 'export {}\n')
    host.restart()
    bind()
    const after = await read()
    expect(after?.entries.find(({ id }) => id === 'R1')).toEqual(r1)
    expect(after?.entries.find(({ id }) => id === 'R2')).toEqual({
      ...r2,
      verdict: 'unverified',
      recorded: 'met',
      applicability: 'stale',
      reasons: ['input_changed']
    })

    expect((await read({}, r1.evidenceId!))?.detail).toMatchObject({
      requirementId: 'R1',
      recorded: 'met',
      evidence: [{ kind: 'command', ref: 'verify R1' }]
    })
    expect((await read({}, 'f'.repeat(64)))?.detail).toBeNull()
    // a locator from outside the granted sources answers like one that never existed
    expect(await read({ source: { sourceId: 'other' } }, r1.evidenceId!)).toMatchObject({
      entries: [],
      detail: null
    })
  })

  it('answers with what was approved and reviewed while it read the files', async () => {
    const { host } = await verifiedOwner()
    const begun = Promise.withResolvers<void>()
    const held = Promise.withResolvers<void>()
    const resolveTarget = host.runtime.resolveRuntimeFileTarget.bind(host.runtime)
    vi.spyOn(host.runtime, 'resolveRuntimeFileTarget').mockImplementation(async (selector) => {
      begun.resolve()
      await held.promise
      return resolveTarget(selector)
    })
    const asking = callMethod(
      host.runtime,
      'heimdall:objectiveRequirements',
      {
        target: { watcherId: WATCHER_ID, connectionId: null, pairingRevision: null },
        filter: {},
        include: ['verification']
      },
      {}
    )
    await begun.promise
    host.rescope({ op: 'correct', id: 'R3', text: 'L-3: Launch output gains nothing.' })
    await recordRequirementReview({
      objectiveStore: host.objectiveStore,
      enrollment: host.enrollment(),
      contract: host.contract,
      target: host.target,
      attemptFingerprint: 'review-during-the-read',
      observedAtMs: Date.UTC(2100, 0),
      results: [
        {
          id: 'R1',
          verdict: 'missing',
          reason: 'No run started.',
          evidence: [{ kind: 'command', ref: 'verify R1 again' }]
        }
      ]
    })
    held.resolve()

    const { references, verification } = ObjectiveRequirementsResultSchema.parse(await asking)
    expect(references?.approvalRevision).toBe(2)
    expect(verification?.entries).toMatchObject([
      { id: 'R1', verdict: 'missing', applicability: 'not-certifying' },
      { id: 'R2', verdict: 'met' },
      { id: 'R3', verdict: 'unverified', recorded: 'met', reasons: ['requirement_changed'] }
    ])
  })

  it('claims no verification for an owner that cannot report any', async () => {
    const { host } = await verifiedOwner()
    const client = await pairedClient(
      host.runtime,
      RUNTIME_CAPABILITIES.filter(
        (capability) => capability !== HEIMDALL_REQUIREMENT_VERIFICATION_RUNTIME_CAPABILITY
      )
    )
    await expect(
      client.call('heimdall:objectiveRequirements', {
        target: REMOTE_TARGET,
        filter: {},
        include: ['intent', 'verification'],
        evidenceId: 'f'.repeat(64)
      })
    ).resolves.toMatchObject({ status: 'approved', verification: null })
    expect(client.environments.read).toHaveBeenLastCalledWith(
      expect.anything(),
      'heimdall:objectiveRequirements',
      { target: expect.anything(), filter: {}, include: ['intent'] }
    )
  })

  it('keeps an older reader on the payload it knows, without touching coverage', async () => {
    const owner = ownerRuntime()
    approvePending(owner.store)
    const before = owner.store.requirements.detail(WATCHER_ID, PAYLOAD)
    const legacy = await callMethod(
      owner.runtime,
      'heimdall:objectiveDetail',
      { watcherId: WATCHER_ID, connectionId: null, pairingRevision: null },
      {
        clientKind: 'runtime',
        clientCapabilities: RUNTIME_CAPABILITIES.filter(
          (capability) => capability !== HEIMDALL_OBJECTIVE_REQUIREMENTS_RUNTIME_CAPABILITY
        )
      }
    )
    expect(legacy).not.toHaveProperty('requirements')
    expect(legacy).not.toHaveProperty('contract.requirements')
    expect(owner.store.requirements.detail(WATCHER_ID, PAYLOAD)).toEqual(before)
  })

  it('refuses a proposal once the objective has ended', async () => {
    const owner = ownerRuntime({ terminalAtMs: 5 })
    await expect(
      callMethod(
        owner.runtime,
        'heimdall:proposeObjectiveRequirements',
        {
          target: { watcherId: WATCHER_ID, connectionId: null, pairingRevision: null },
          request: { ...REMOVE_R3, baseRevision: 0 }
        },
        {}
      )
    ).resolves.toMatchObject({ status: 'refused', reason: 'watcher-ended' })
    expect(owner.store.requirements.state(WATCHER_ID, PAYLOAD)?.pending?.reducedIds).toEqual([])
  })
})
