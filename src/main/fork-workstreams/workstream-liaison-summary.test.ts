import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  LIAISON_SUMMARY_PART_MAX,
  LIAISON_SUMMARY_VERSION_CAP
} from '../../shared/fork-workstreams/liaison-summary-schema'
import type { TrackerRef, Workstream } from '../../shared/fork-workstreams/workstream-types'
import { WorkstreamService, type WorkstreamPorts } from './workstream-service'
import { WorkstreamStore } from './workstream-store'

const ACME: TrackerRef = {
  provider: 'jira',
  key: 'ACME-412',
  url: 'https://acme.example/browse/ACME-412',
  title: 'Charge sales tax at checkout'
}

describe('WorkstreamService liaison summary', () => {
  let root: string
  let sessionCounter: number
  let runCounter: number

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'workstream-liaison-summary-'))
    sessionCounter = 0
    runCounter = 0
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  function build() {
    const store = new WorkstreamStore(join(root, 'profile', 'workstreams'))
    const runs: string[] = []
    const ports: WorkstreamPorts = {
      workspaceDir: () => join(root, 'quirky', 'workspaces'),
      branchPrefix: () => Promise.resolve('you'),
      fetchTracker: () => Promise.resolve({ description: 'Tax per region.' }),
      ensureProjectGroup: () => Promise.resolve('group-1'),
      createFolderWorkspace: () => Promise.resolve({ id: `fw-${(sessionCounter += 1)}` }),
      removeFolderWorkspace: () => Promise.resolve(),
      mintOrchestratorSessionId: (agent) => `${agent}_session_${(runCounter += 1)}`,
      createRun: () => {
        runs.push('run')
        return `run_${runs.length}`
      },
      launchOrchestrator: () => Promise.resolve(),
      stopOrchestrator: () => Promise.resolve(),
      removeMember: () => Promise.resolve(),
      memberExists: () => Promise.resolve(false),
      repoIdentity: ({ repoId, hostId }) => Promise.resolve(`repo:${repoId}@${hostId}`),
      sessionWorkspace: () => Promise.resolve(null),
      attachDestination: () => Promise.reject(new Error('not used')),
      readMemberEvidence: () =>
        Promise.resolve({
          exists: true,
          dirtyFileCount: 0,
          unpushedCommitCount: 0,
          review: 'merged'
        }),
      liveWorkerCount: () => 2
    }
    return { service: new WorkstreamService({ store, ports }) }
  }

  type Harness = ReturnType<typeof build>

  async function createAcme(harness: Harness): Promise<Workstream> {
    return harness.service.create({ tracker: ACME, orchestratorAgent: 'claude' })
  }

  const asOrchestrator = (workstream: Workstream) => ({
    agentSessionId: workstream.orchestrator.agentSessionId
  })
  const asLiaison = (workstream: Workstream) => ({
    agentSessionId: workstream.liaison?.agentSessionId ?? null
  })
  const user = { agentSessionId: null }
  const parts = { whereThingsStand: 'API in review', next: 'Merge the API PR' }

  it('lets only the liaison write, and gives the first version the first-report reason', async () => {
    const harness = build()
    const created = await createAcme(harness)

    for (const caller of [asOrchestrator(created), user, { agentSessionId: 'claude_other' }]) {
      await expect(
        harness.service.summarySet(created.id, { ...parts, reason: 'asked' }, caller)
      ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
    }
    expect(harness.service.get(created.id).workstream.liaisonSummaries ?? []).toEqual([])

    const first = await harness.service.summarySet(
      created.id,
      { ...parts, risks: '  Ordering untested  ', reason: 'asked' },
      asLiaison(created)
    )

    expect(first.stored).toBe(true)
    expect(first.workstream.liaisonSummaries).toEqual([
      {
        version: 1,
        ...parts,
        risks: 'Ordering untested',
        reason: 'first-report',
        writtenAt: expect.any(String)
      }
    ])
  })

  it('appends later rewrites with the named reason and skips an identical one', async () => {
    const harness = build()
    const created = await createAcme(harness)
    const liaison = asLiaison(created)
    await harness.service.summarySet(created.id, { ...parts, reason: 'report' }, liaison)

    const identical = await harness.service.summarySet(
      created.id,
      {
        whereThingsStand: ` ${parts.whereThingsStand} `,
        next: parts.next,
        reason: 'milestone'
      },
      liaison
    )
    const changed = await harness.service.summarySet(
      created.id,
      { ...parts, next: 'Open the UI PR', reason: 'milestone' },
      liaison
    )

    expect(identical.stored).toBe(false)
    expect(changed.stored).toBe(true)
    expect(
      changed.workstream.liaisonSummaries?.map((entry) => [entry.version, entry.reason])
    ).toEqual([
      [1, 'first-report'],
      [2, 'milestone']
    ])
  })

  it('writes nothing for an identical rewrite', async () => {
    const harness = build()
    const created = await createAcme(harness)
    await harness.service.summarySet(created.id, { ...parts, reason: 'report' }, asLiaison(created))
    const before = harness.service.get(created.id).workstream
    const changes: string[] = []
    harness.service.onChanged((changedId) => changes.push(changedId))

    await harness.service.summarySet(created.id, { ...parts, reason: 'asked' }, asLiaison(created))

    expect(changes).toEqual([])
    expect(harness.service.get(created.id).workstream.updatedAt).toBe(before.updatedAt)
  })

  it('stores one version and broadcasts once for concurrent identical rewrites', async () => {
    const harness = build()
    const created = await createAcme(harness)
    const input = { ...parts, reason: 'report' as const }
    const changes: string[] = []
    harness.service.onChanged((changedId) => changes.push(changedId))

    const results = await Promise.all([
      harness.service.summarySet(created.id, input, asLiaison(created)),
      harness.service.summarySet(created.id, input, asLiaison(created))
    ])

    expect(results.map((result) => result.stored)).toEqual([true, false])
    expect(harness.service.get(created.id).workstream.liaisonSummaries).toHaveLength(1)
    expect(changes).toEqual([created.id])
  })

  it('refuses a write queued behind turning the liaison off', async () => {
    const harness = build()
    const created = await createAcme(harness)

    const disabling = harness.service.setLiaisonEnabled(created.id, false, user)
    const writing = harness.service.summarySet(
      created.id,
      { ...parts, reason: 'report' },
      asLiaison(created)
    )

    await disabling
    await expect(writing).rejects.toMatchObject({ reason: 'liaison_not_enabled' })
    expect(harness.service.get(created.id).workstream.liaisonSummaries ?? []).toEqual([])
  })

  it('refuses a write queued behind a liaison replacement', async () => {
    const harness = build()
    const created = await createAcme(harness)
    const stale = asLiaison(created)

    const replacing = harness.service.updateLiaison(created.id, {
      agentSessionId: 'claude_replacement'
    })
    const writing = harness.service.summarySet(created.id, { ...parts, reason: 'report' }, stale)

    await replacing
    await expect(writing).rejects.toMatchObject({ reason: 'caller_not_allowed' })
    expect(harness.service.get(created.id).workstream.liaisonSummaries ?? []).toEqual([])
  })

  it('drops the oldest versions beyond the cap and keeps numbering upward', async () => {
    const harness = build()
    const created = await createAcme(harness)
    const total = LIAISON_SUMMARY_VERSION_CAP + 2

    for (let index = 1; index <= total; index += 1) {
      await harness.service.summarySet(
        created.id,
        { whereThingsStand: `State ${index}`, next: 'Next', reason: 'report' },
        asLiaison(created)
      )
    }

    const versions = harness.service.get(created.id).workstream.liaisonSummaries ?? []
    expect(versions).toHaveLength(LIAISON_SUMMARY_VERSION_CAP)
    expect(versions[0]?.version).toBe(3)
    expect(versions.at(-1)?.version).toBe(total)
  })

  it('refuses invalid parts, a disabled liaison and an archived workstream', async () => {
    const harness = build()
    const created = await createAcme(harness)
    const liaison = asLiaison(created)

    for (const invalid of [
      { whereThingsStand: '   ', next: 'Next' },
      { whereThingsStand: 'Stand', next: '' },
      { whereThingsStand: 'x'.repeat(LIAISON_SUMMARY_PART_MAX + 1), next: 'Next' },
      {
        whereThingsStand: 'Stand',
        next: 'Next',
        risks: 'x'.repeat(LIAISON_SUMMARY_PART_MAX + 1)
      }
    ]) {
      await expect(
        harness.service.summarySet(created.id, { ...invalid, reason: 'report' }, liaison)
      ).rejects.toMatchObject({ code: 'invalid_argument', reason: 'summary_invalid' })
    }
    expect(harness.service.get(created.id).workstream.liaisonSummaries ?? []).toEqual([])

    await harness.service.setLiaisonEnabled(created.id, false, user)
    await expect(
      harness.service.summarySet(created.id, { ...parts, reason: 'report' }, liaison)
    ).rejects.toMatchObject({ reason: 'liaison_not_enabled' })

    await harness.service.closeCommit(created.id, { removeWorkspaceKeys: [] })
    await expect(
      harness.service.summarySet(created.id, { ...parts, reason: 'report' }, liaison)
    ).rejects.toMatchObject({ reason: 'workstream_archived' })
  })

  it('moves the seen marker forward only, capped at the newest version', async () => {
    const harness = build()
    const created = await createAcme(harness)
    for (const next of ['One', 'Two', 'Three']) {
      await harness.service.summarySet(
        created.id,
        { ...parts, next, reason: 'report' },
        asLiaison(created)
      )
    }
    const seen = async (version: number) =>
      (await harness.service.summaryMarkSeen(created.id, { version })).workstream
        .liaisonSummarySeenVersion

    expect(await seen(2)).toBe(2)
    expect(await seen(1)).toBe(2)
    expect(await seen(0)).toBe(2)
    expect(await seen(99)).toBe(3)
    expect(await seen(2)).toBe(3)
  })

  it('marks nothing seen before a first version exists, and writes nothing when unchanged', async () => {
    const harness = build()
    const created = await createAcme(harness)
    const changes: string[] = []
    harness.service.onChanged((changedId) => changes.push(changedId))

    const result = await harness.service.summaryMarkSeen(created.id, { version: 5 })

    expect(result.workstream.liaisonSummarySeenVersion ?? 0).toBe(0)
    expect(changes).toEqual([])
  })

  it('stamps the last orchestrator report time on every report path', async () => {
    const harness = build()
    const created = await createAcme(harness)
    const stamped = () => harness.service.get(created.id).workstream.lastOrchestratorReportAt
    expect(stamped() ?? null).toBeNull()

    const before = Date.now()
    await harness.service.report(created.id, { text: 'Halfway there' }, asOrchestrator(created))
    const whileRunning = stamped()
    expect(whileRunning).toEqual(expect.any(String))
    expect(Date.parse(whileRunning ?? '')).toBeGreaterThanOrEqual(before)
    expect(
      harness.service
        .get(created.id)
        .workstream.activity.some((entry) => entry.summary === 'Halfway there')
    ).toBe(false)

    await harness.service.updateLiaison(created.id, { state: 'stopped' })
    await new Promise((resolve) => setTimeout(resolve, 5))
    await harness.service.report(created.id, { text: 'Branch is up' }, asOrchestrator(created))
    const whileStopped = stamped()
    expect(Date.parse(whileStopped ?? '')).toBeGreaterThan(Date.parse(whileRunning ?? ''))

    await new Promise((resolve) => setTimeout(resolve, 5))
    await harness.service.report(
      created.id,
      { text: 'Merged', milestone: true },
      asOrchestrator(created)
    )
    const afterMilestoneReport = stamped()
    expect(Date.parse(afterMilestoneReport ?? '')).toBeGreaterThan(Date.parse(whileStopped ?? ''))

    await new Promise((resolve) => setTimeout(resolve, 5))
    await harness.service.milestone(created.id, 'Shipped')
    expect(Date.parse(stamped() ?? '')).toBeGreaterThan(Date.parse(afterMilestoneReport ?? ''))
  })
})
