import { afterEach, expect, it, vi } from 'vitest'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../shared/agent-session-record.test-fixture'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../../../structured-worker-identity'
import { adaptiveLoop } from '../../../../../fork-loops/loop-budget.test-support'
import { closeHarnessDatabases } from '../../../../../fork-loops/loop-driver.test-support'
import { createNestedHarness } from '../../../../../fork-loops/loop-nested-work.test-support'
import { bindLoopNestedWork } from '../../fork-loops/service-binding'
import { createOrchestrationWorkerReleaseHarness } from './worker-release.test-support'
import { reopenSettledWorker } from './worker-follow-up'

const hostRef = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock('../../../../../native-chat/agent-session-wire/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => hostRef.current
}))

const h = createOrchestrationWorkerReleaseHarness()
afterEach(() => {
  h.cleanup()
  hostRef.current = null
  structuredWorkerIdentities.clear()
  closeHarnessDatabases()
})

function closedWorker(options: { readable?: boolean; uncertainOwner?: boolean } = {}) {
  h.setup()
  const sessionId = '313edfe3-7519-4f49-9e7d-818a8f694efd'
  const workspaceId = 'repo::worktree'
  const handle = mintStructuredWorkerHandle()
  const paneKey = mintStructuredWorkerPaneKey(sessionId)
  const processIncarnation = structuredWorkerProcessIncarnation(sessionId)
  const lease = agentSessionLeaseFixture({
    sessionId,
    claimStatus: 'released',
    ownerProcess: null,
    unreconciled: options.uncertainOwner ?? false,
    deathEvidence: { kind: 'exit-observed', detail: 'stop', observedAt: 3 }
  })
  const saved = agentSessionRecordFixture(lease)
  const record = { ...saved, location: { ...saved.location, workspaceId } }
  const visible: string[] = []
  const revealSession = vi.fn(async () => ({
    sessionId,
    workspaceId,
    agent: record.provider,
    readable: options.readable ?? true
  }))
  const send = vi.fn(async () => ({
    ok: true,
    value: { clientMessageId: 'brief', submission: { dispatchState: 'accepted' } }
  }))
  hostRef.current = {
    deps: {
      store: {
        getRecord: (id: string) => (id === sessionId ? record : null),
        listRecords: () => [record]
      }
    },
    getPersistedVisibleSessionTabIndex: () => ({ present: true, sessionIds: visible }),
    revealSession,
    send
  }
  vi.spyOn(h.runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  vi.spyOn(h.runtime, 'publishStructuredAgentSessionTab').mockImplementation(async (tab) => {
    visible.push(tab.sessionId)
  })
  const task = h.db.createTask({ runId: h.activeRunId, spec: 'original task' })
  const { dispatch } = h.db.createStartingWorkerDispatch({
    taskId: task.id,
    startOptions: {},
    creator: { kind: 'system' },
    maxDepth: 1
  })
  h.db.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle,
    paneKey,
    processIncarnation,
    worktreeId: workspaceId,
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    effects: [],
    setupState: 'not_applicable',
    terminalOwnership: 'created'
  })
  h.db.markWorkerDispatchReady(dispatch.id)
  h.settle(task.id, dispatch.id, 'succeeded')
  const requested = h.db.requestWorkerTerminalRelease(dispatch.id)
  if (requested.disposition !== 'requested') {
    throw new Error('Expected the released chat fixture to own its resource')
  }
  h.db.settleWorkerTerminalRelease(requested.resource.id)
  return { sessionId, workspaceId, handle, dispatch, revealSession, send }
}

it('a released chat receives the new Dispatch brief on its original saved session', async () => {
  const prior = closedWorker()
  const result = await reopenSettledWorker(
    { runtime: h.runtime },
    { dispatchId: prior.dispatch.id, from: 'term_coord' }
  )
  expect(result?.dispatchId).toBeDefined()
  expect(prior.revealSession).toHaveBeenCalledExactlyOnceWith(prior.sessionId)
  expect(h.runtime.publishStructuredAgentSessionTab).toHaveBeenCalledExactlyOnceWith({
    sessionId: prior.sessionId,
    workspaceId: prior.workspaceId,
    agent: 'claude',
    activate: false
  })
  expect(prior.send).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      envelope: expect.objectContaining({ sessionId: prior.sessionId })
    })
  )
  expect(h.db.getWorkerTerminalResourceByHandle(prior.handle)?.owner_dispatch_id).toBe(
    result?.dispatchId
  )
  expect(h.db.getWorkerTerminalResourceByOwner(prior.dispatch.id)?.release_state).toBe('released')
  expect(h.runtime.createTerminal).not.toHaveBeenCalled()
})

it('does not reopen a chat whose loop has nothing left for it', async () => {
  const loops = createNestedHarness({ config: adaptiveLoop({ caps: { maxCostUsd: 5 } }) })
  await loops.startTurn()
  const prior = closedWorker()
  bindLoopNestedWork(h.runtime, loops.work)
  await loops.start(prior.sessionId)
  loops.agents.set(prior.sessionId, { seen: 'exited', cost: { costUsd: 5, isPartial: false } })
  await loops.work.refresh('loop-1', { readsAll: true })
  await expect(
    reopenSettledWorker(
      { runtime: h.runtime, caller: { kind: 'local-cli' } },
      { dispatchId: prior.dispatch.id, from: 'term_coord' }
    )
  ).rejects.toThrow('used up its cost limit')
  expect(prior.revealSession).not.toHaveBeenCalled()
  expect(prior.send).not.toHaveBeenCalled()
  await loops.service.shutdown()
})

it.each([{ readable: false }, { uncertainOwner: true }])(
  'does not replace a chat whose original session cannot resume (%j)',
  async (options) => {
    const prior = closedWorker(options)
    await expect(
      reopenSettledWorker(
        { runtime: h.runtime },
        { dispatchId: prior.dispatch.id, from: 'term_coord' }
      )
    ).rejects.toThrow()
    expect(prior.send).not.toHaveBeenCalled()
    expect(h.runtime.publishStructuredAgentSessionTab).not.toHaveBeenCalled()
    expect(h.runtime.createTerminal).not.toHaveBeenCalled()
  }
)
