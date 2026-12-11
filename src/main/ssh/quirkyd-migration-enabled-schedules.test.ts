import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSqliteTestStore, closeTestStores } from '../persistence-test-harness'
import { Store } from '../persistence/loading-store/store'
import { AutomationService } from '../automations/service'
import type { AutomationRun } from '../../shared/automations-types'
import type { SshTarget } from '../../shared/ssh-types'
import {
  abortStagedQuirkydMigrationCatalogByReferenceDurably,
  abortStagedQuirkydMigrationCatalogDurably,
  commitStagedQuirkydMigrationCatalogDurably,
  stageQuirkydMigrationCatalogDurably
} from '../runtime/quirkyd-migration-catalog-import'
import {
  abortQuirkydMigrationCutover,
  commitQuirkydMigrationDestination,
  stageQuirkydMigrationDestination,
  type QuirkydMigrationDestinationCatalog
} from './quirkyd-migration-cutover-coordinator'
import { QUIRKYD_MIGRATION_ENABLED_SCHEDULES_UNSUPPORTED } from './quirkyd-migration-catalog-client'
import { findQuirkydMigrationSourceCutoverForTarget } from './quirkyd-migration-cutover-journal'
import { fenceQuirkydMigrationSource } from './quirkyd-migration-source-fence'
import { SshTargetQuirkydClaims } from './targets/ssh-target-quirkyd-claims'

const TARGET: SshTarget = {
  id: 'relay',
  label: 'Fixture',
  host: 'fixture.invalid',
  port: 22,
  username: 'fixture',
  generation: 4
}
const APPROVED_HASH = 'b'.repeat(64)
const directories: string[] = []

afterEach(async () => {
  await closeTestStores()
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

async function setup(options: { liveRun?: boolean; paused?: boolean } = {}) {
  const userDataPath = mkdtempSync(join(tmpdir(), 'quirkyd-enabled-schedules-'))
  directories.push(userDataPath)
  const sourcePath = join(userDataPath, 'source', 'quirky-data.json')
  const destinationPath = join(userDataPath, 'destination', 'quirky-data.json')
  const source = createSqliteTestStore(Store, { dataFile: sourcePath })
  const server = createSqliteTestStore(Store, {
    dataFile: destinationPath,
    storageAuthority: 'runtime'
  })
  source.addSshTarget(TARGET)
  source.addRepo({
    id: 'repo-1',
    path: '/fixture/project',
    displayName: 'Project',
    badgeColor: '#737373',
    kind: 'folder',
    addedAt: 1,
    connectionId: TARGET.id
  })
  const firstOccurrence = new Date(2035, 0, 1, 9).getTime()
  const automation = source.createAutomation({
    name: 'Schedule',
    prompt: 'Review only',
    projectId: 'repo-1',
    agentId: 'codex',
    enabled: !options.paused,
    workspaceMode: 'new_per_run',
    baseBranch: 'main',
    setupDecision: 'run',
    approvedSetupHash: APPROVED_HASH,
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    timezone: 'UTC',
    dtstart: firstOccurrence
  })
  const occurrence = source.createAutomationRun(automation, firstOccurrence)
  if (!options.liveRun) {
    source.updateAutomationRun({ runId: occurrence.id, status: 'completed' })
  }
  const claims = new SshTargetQuirkydClaims(source)
  const fenced = await fenceQuirkydMigrationSource({
    userDataPath,
    store: source,
    claims,
    targetId: TARGET.id,
    destinationEnvironmentId: 'server',
    destinationName: 'Managed fixture',
    terminalProof: { verdict: 'exited', provenPtyIds: [] }
  })
  const destination: QuirkydMigrationDestinationCatalog = {
    readState: async (manifest) => server.getQuirkydMigrationCatalogState(manifest),
    stage: (manifest) => stageQuirkydMigrationCatalogDurably({ store: server, manifest }),
    commit: (manifest) =>
      commitStagedQuirkydMigrationCatalogDurably({
        store: server,
        manifest,
        onDurableCommit: () => undefined
      }),
    abort: (manifest) => abortStagedQuirkydMigrationCatalogDurably({ store: server, manifest }),
    abortByReference: (reference) =>
      abortStagedQuirkydMigrationCatalogByReferenceDurably({
        store: server,
        reference
      }),
    stageChunk: async (request) => server.stageQuirkydMigrationSnapshotChunk(request)
  }
  return {
    fenced,
    source,
    server,
    destination,
    automation,
    occurrence,
    sourcePath,
    destinationPath,
    journal: () => findQuirkydMigrationSourceCutoverForTarget(userDataPath, TARGET.id),
    context: { userDataPath, store: source, claims, destination }
  }
}

async function setupFenced(options?: { paused?: boolean }) {
  const h = await setup(options)
  if (h.fenced.outcome !== 'fenced') {
    throw new Error(h.fenced.reason)
  }
  return { ...h, cutover: h.fenced.cutover }
}

describe('managed SSH schedule handoff', () => {
  it('leaves a running schedule on the source until its run settles', async () => {
    const h = await setup({ liveRun: true })
    expect(h.fenced).toMatchObject({
      outcome: 'refused',
      code: 'quirkyd_migration_preflight_blocked'
    })
    expect(h.journal()).toBeNull()
    expect(h.source.listAutomations()).toMatchObject([{ id: h.automation.id, enabled: true }])
  })

  it('refuses to reserve a run from a stale enabled read after the fence is durable', async () => {
    const h = await setupFenced()
    expect(h.automation.enabled).toBe(true)
    expect(() => h.source.createAutomationRun(h.automation, h.automation.nextRunAt)).toThrow('held')
    expect(() =>
      h.source.advanceAutomationNextRun(h.automation.id, h.automation.nextRunAt)
    ).toThrow('held')
    expect(h.source.listAutomationRuns(h.automation.id)).toMatchObject([{ id: h.occurrence.id }])
    await expect(
      commitQuirkydMigrationDestination(h.context, h.cutover.migrationId)
    ).resolves.toMatchObject({
      phase: 'destination-committed'
    })
  })

  it('keeps the downgrade copy paused, gates unflushed imports, and replays a commit without enabling twice', async () => {
    const h = await setupFenced()
    const { migrationId } = h.cutover
    const reloadSource = createSqliteTestStore(Store, { dataFile: h.sourcePath })
    expect(reloadSource.listAutomations()).toMatchObject([{ id: h.automation.id, enabled: false }])
    expect(() => h.source.updateAutomation(h.automation.id, { enabled: true })).toThrow('held')
    await stageQuirkydMigrationDestination(h.context, migrationId)
    expect(h.server.listAutomations()).toEqual([])

    const flushPending = h.server.flushPendingOrThrowAsync.bind(h.server)
    const flush = vi
      .spyOn(h.server, 'flushPendingOrThrowAsync')
      .mockImplementation((options) =>
        h.server.getQuirkydMigrationCatalogState(h.cutover.manifest).state === 'committed'
          ? Promise.reject(new Error('disk full'))
          : flushPending(options)
      )
    await expect(commitQuirkydMigrationDestination(h.context, migrationId)).rejects.toThrow(
      'disk full'
    )
    expect(h.server.listAutomationsForScope().automations).toEqual([])
    expect(h.server.getQuirkydMigrationCatalogState(h.cutover.manifest)).toMatchObject({
      state: 'committed'
    })
    await expect(abortQuirkydMigrationCutover(h.context, migrationId)).rejects.toThrow('disk full')
    expect(h.journal()?.phase).toBe('destination-staged')
    expect(h.source.listAutomations()).toMatchObject([{ enabled: false }])
    flush.mockRestore()

    const commit = h.destination.commit
    vi.spyOn(h.destination, 'commit').mockImplementationOnce(async (manifest) => {
      await commit(manifest)
      throw new Error('lost commit response')
    })
    await expect(commitQuirkydMigrationDestination(h.context, migrationId)).rejects.toThrow(
      'lost commit response'
    )
    expect(h.journal()?.phase).toBe('destination-staged')
    expect(h.source.listAutomations()).toMatchObject([{ enabled: false }])
    await expect(commitQuirkydMigrationDestination(h.context, migrationId)).resolves.toMatchObject({
      phase: 'destination-committed'
    })
    expect(h.server.listAutomationsForScope().automations).toMatchObject([
      {
        id: h.automation.id,
        enabled: true,
        schedulerOwner: 'remote_host_service',
        setupDecision: 'skip',
        nextRunAt: h.source.listAutomations()[0]?.nextRunAt
      }
    ])
    expect(h.server.listAutomations()[0]?.approvedSetupHash).toBeUndefined()
    expect(h.source.listAutomations()[0]?.approvedSetupHash).toBe(APPROVED_HASH)
    expect(h.server.listAutomationRuns(h.automation.id)).toMatchObject([
      { id: h.occurrence.id, scheduledFor: h.occurrence.scheduledFor }
    ])
    await expect(abortQuirkydMigrationCutover(h.context, migrationId)).resolves.toMatchObject({
      outcome: 'refused'
    })
    const restarted = createSqliteTestStore(Store, {
      dataFile: h.destinationPath,
      storageAuthority: 'runtime'
    })
    expect(restarted.listAutomations()).toMatchObject([{ id: h.automation.id, enabled: true }])
    restarted.updateAutomation(h.automation.id, { enabled: false })
    restarted.commitStagedQuirkydMigrationCatalog(h.cutover.manifest)
    expect(restarted.listAutomations()).toMatchObject([{ id: h.automation.id, enabled: false }])
  })

  it('retains a paused definition and its history without trusting setup approval from the source', async () => {
    const h = await setupFenced({ paused: true })
    await commitQuirkydMigrationDestination(h.context, h.cutover.migrationId)
    expect(h.server.listAutomations()).toMatchObject([
      { id: h.automation.id, enabled: false, setupDecision: 'skip' }
    ])
    expect(h.server.listAutomations()[0]?.approvedSetupHash).toBeUndefined()
    expect(h.source.listAutomations()).toMatchObject([
      { id: h.automation.id, enabled: false, approvedSetupHash: APPROVED_HASH }
    ])
    expect(h.server.listAutomationRuns(h.automation.id)).toMatchObject([{ id: h.occurrence.id }])
  })

  it('restores the source after durable abort and rejects a delayed stage after restart', async () => {
    const h = await setupFenced()
    await stageQuirkydMigrationDestination(h.context, h.cutover.migrationId)
    const abort = h.destination.abort
    vi.spyOn(h.destination, 'abort').mockImplementationOnce(async (manifest) => {
      await abort(manifest)
      throw new Error('lost abort response')
    })
    await expect(abortQuirkydMigrationCutover(h.context, h.cutover.migrationId)).resolves.toEqual({
      outcome: 'released',
      evidence: 'catalog-absent'
    })
    const source = createSqliteTestStore(Store, { dataFile: h.sourcePath })
    expect(source.listAutomations()).toMatchObject([{ id: h.automation.id, enabled: true }])
    expect(source.getSshTarget(TARGET.id)?.quirkydFence).toBeUndefined()
    const restarted = createSqliteTestStore(Store, { dataFile: h.destinationPath })
    expect(() => restarted.stageQuirkydMigrationCatalog(h.cutover.manifest)).toThrow(
      'enabled_schedule_aborted'
    )
    expect(() => restarted.commitStagedQuirkydMigrationCatalog(h.cutover.manifest)).toThrow(
      'catalog_not_staged'
    )
    expect(restarted.listAutomations()).toEqual([])
  })

  it.each([false, true])(
    'requires absence proof after an attempted stage (%s)',
    async (attempted) => {
      const h = await setupFenced()
      if (attempted) {
        vi.spyOn(h.destination, 'stage').mockRejectedValueOnce(new Error('lost stage response'))
        await expect(
          stageQuirkydMigrationDestination(h.context, h.cutover.migrationId)
        ).rejects.toThrow('lost stage response')
      }
      vi.spyOn(h.destination, 'readState').mockRejectedValue(
        new Error(QUIRKYD_MIGRATION_ENABLED_SCHEDULES_UNSUPPORTED)
      )
      const abort = abortQuirkydMigrationCutover(h.context, h.cutover.migrationId)
      if (attempted) {
        await expect(abort).rejects.toThrow(QUIRKYD_MIGRATION_ENABLED_SCHEDULES_UNSUPPORTED)
        expect(h.journal()?.scheduleStageAttempted).toBe(true)
      } else {
        await expect(abort).resolves.toMatchObject({
          outcome: 'released',
          evidence: 'destination-unsupported'
        })
      }
      expect(h.source.listAutomations()).toMatchObject([
        { id: h.automation.id, enabled: !attempted }
      ])
    }
  )

  it('rechecks the destination launch permission before committing a staged schedule', async () => {
    const h = await setupFenced()
    await stageQuirkydMigrationDestination(h.context, h.cutover.migrationId)
    h.server.updateSettings({ agentDefaultArgs: { codex: '--unreviewed-host-default' } })
    await expect(h.destination.commit(h.cutover.manifest)).rejects.toThrow(
      'quirkyd_migration_schedule_launch_policy_changed'
    )
    expect(h.server.listAutomations()).toEqual([])
    expect(h.source.listAutomations()).toMatchObject([{ enabled: false }])
    await expect(
      abortQuirkydMigrationCutover(h.context, h.cutover.migrationId)
    ).resolves.toMatchObject({ outcome: 'released' })
  })

  it('launches the next occurrence only from the committed server scheduler', async () => {
    const h = await setupFenced()
    await commitQuirkydMigrationDestination(h.context, h.cutover.migrationId)
    const due = new Date(2035, 0, 2, 9).getTime()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(due)
    const sourceLaunch = vi.fn(async () => ({
      workspaceId: 'source-fixture',
      terminalSessionId: null
    }))
    const serverLaunch = vi.fn(async () => ({
      workspaceId: 'server-fixture',
      terminalSessionId: null
    }))
    const source = new AutomationService(h.source, { headlessDispatcher: sourceLaunch })
    const settled = Promise.withResolvers<AutomationRun>()
    const server = new AutomationService(h.server, {
      allowRemoteHostScheduling: true,
      headlessDispatcher: serverLaunch,
      onAutomationsChanged: () => {
        const run = h.server
          .listAutomationRuns(h.automation.id)
          .find(
            (row) =>
              row.id !== h.occurrence.id && row.status !== 'pending' && row.status !== 'dispatching'
          )
        if (run) {
          settled.resolve(run)
        }
      }
    })
    try {
      source.start()
      server.start()
      await expect(settled.promise).resolves.toMatchObject({
        scheduledFor: due,
        status: 'dispatched'
      })
      expect(sourceLaunch).not.toHaveBeenCalled()
      expect(serverLaunch).toHaveBeenCalledTimes(1)
      expect(h.source.listAutomationRuns(h.automation.id)).toMatchObject([{ id: h.occurrence.id }])
    } finally {
      source.stop()
      server.stop()
      clock.mockRestore()
    }
  }, 5_000)
})
