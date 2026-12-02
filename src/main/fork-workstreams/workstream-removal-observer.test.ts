import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { observeWorktreeRemovals } from './workstream-removal-observer'
import { WorkstreamService, type WorkstreamPorts } from './workstream-service'
import { WorkstreamStore } from './workstream-store'

const WEB: WorkspaceKey = 'worktree:repo::/w/web'
const WEB_ID = 'repo::/w/web'

class FakeLifecycleSource {
  private listeners = new Set<
    (event: { kind: string; worktreeId: string; hostId?: string }) => void
  >()

  onWorktreeLifecycle(
    listener: (event: { kind: string; worktreeId: string; hostId?: string }) => void
  ) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  emit(event: { kind: string; worktreeId: string; hostId?: string }): void {
    this.listeners.forEach((listener) => listener(event))
  }
}

describe('worktree removal observer', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'workstream-removal-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  function build(
    dirtyFileCount: number | 'unknown' = 0,
    readDirtyFileCount: () => number | 'unknown' = () => dirtyFileCount
  ) {
    const ports: WorkstreamPorts = {
      workspaceDir: () => join(root, 'quirky', 'workspaces'),
      branchPrefix: () => Promise.resolve(null),
      fetchTracker: () => Promise.resolve({}),
      ensureProjectGroup: () => Promise.resolve('group-1'),
      createFolderWorkspace: () => Promise.resolve({ id: 'fw-1' }),
      removeFolderWorkspace: () => Promise.resolve(),
      mintOrchestratorSessionId: (agent) => `${agent}_session_1`,
      createRun: () => 'run_1',
      launchOrchestrator: () => Promise.resolve(),
      stopOrchestrator: () => Promise.resolve(),
      removeMember: () => Promise.resolve(),
      memberExists: () => Promise.resolve(true),
      repoIdentity: ({ repoId, hostId }) => Promise.resolve(`repo:${repoId}@${hostId}`),
      sessionWorkspace: () => Promise.resolve(null),
      attachDestination: () => Promise.reject(new Error('not used')),
      readMemberEvidence: () =>
        Promise.resolve({
          exists: true,
          dirtyFileCount: readDirtyFileCount(),
          unpushedCommitCount: 0,
          review: 'none'
        }),
      liveWorkerCount: () => 0
    }
    return new WorkstreamService({
      store: new WorkstreamStore(join(root, 'profile', 'workstreams')),
      ports
    })
  }

  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  it('detaches a member an orchestrator removed, and writes the removal to the activity and log.md', async () => {
    const service = build(2)
    const source = new FakeLifecycleSource()
    observeWorktreeRemovals(source, service)
    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    await service.registerOwnedMember(created.id, {
      hostId: 'local',
      workspaceKey: WEB,
      branch: 'b'
    })

    source.emit({ kind: 'removed', worktreeId: WEB_ID })
    await settle()

    const record = service.get(created.id).workstream
    expect(record.members).toEqual([])
    expect(record.activity.at(-1)).toMatchObject({
      kind: 'worktree-removed',
      subject: WEB,
      summary: `Removed ${WEB} (2 modified files discarded)`
    })
    expect(readFileSync(join(record.home.folderPath, 'log.md'), 'utf8')).toContain(
      `Removed ${WEB} (2 modified files discarded)`
    )
  })

  it('notes no discarded changes when none are known, and ignores creations and unrelated worktrees', async () => {
    const service = build('unknown')
    const source = new FakeLifecycleSource()
    observeWorktreeRemovals(source, service)
    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    await service.registerOwnedMember(created.id, {
      hostId: 'local',
      workspaceKey: WEB,
      branch: 'b'
    })

    source.emit({ kind: 'created', worktreeId: WEB_ID })
    source.emit({ kind: 'removed', worktreeId: 'repo::/w/other' })
    await settle()
    expect(service.get(created.id).workstream.members).toHaveLength(1)

    source.emit({ kind: 'removed', worktreeId: WEB_ID })
    await settle()

    expect(service.get(created.id).workstream.activity.at(-1)?.summary).toBe(`Removed ${WEB}`)
  })

  it('records a removal once when the close itself removed the member', async () => {
    const service = build()
    const source = new FakeLifecycleSource()
    observeWorktreeRemovals(source, service)
    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    await service.registerOwnedMember(created.id, {
      hostId: 'local',
      workspaceKey: WEB,
      branch: 'b'
    })

    const closing = service.closeCommit(created.id, { removeWorkspaceKeys: [WEB] })
    source.emit({ kind: 'removed', worktreeId: WEB_ID })
    await closing
    await settle()

    const removals = service
      .get(created.id)
      .workstream.activity.filter((entry) => entry.kind === 'worktree-removed')
    expect(removals).toHaveLength(1)
  })

  it('leaves an archived workstream alone', async () => {
    const service = build()
    const source = new FakeLifecycleSource()
    observeWorktreeRemovals(source, service)
    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    await service.attachMember(created.id, { hostId: 'local', workspaceKey: WEB })
    await service.closeCommit(created.id, { removeWorkspaceKeys: [] })

    source.emit({ kind: 'removed', worktreeId: WEB_ID })
    await settle()

    expect(service.get(created.id).workstream.members).toHaveLength(1)
  })

  it('detaches only the member on the host that removed the worktree when two hosts share a key', async () => {
    const service = build()
    const source = new FakeLifecycleSource()
    observeWorktreeRemovals(source, service)
    const mine = await service.create({ name: 'Local one', orchestratorAgent: 'claude' })
    const theirs = await service.create({ name: 'Remote one', orchestratorAgent: 'claude' })
    await service.attachMember(mine.id, { hostId: 'local', workspaceKey: WEB })
    await service.attachMember(theirs.id, { hostId: 'runtime:env-1', workspaceKey: WEB })

    source.emit({ kind: 'removed', worktreeId: WEB_ID })
    await settle()

    expect(service.get(mine.id).workstream.members).toEqual([])
    expect(service.get(theirs.id).workstream.members).toHaveLength(1)

    source.emit({ kind: 'removed', worktreeId: WEB_ID, hostId: 'ssh:other' })
    await settle()
    expect(service.get(theirs.id).workstream.members).toHaveLength(1)

    source.emit({ kind: 'removed', worktreeId: WEB_ID, hostId: 'runtime:env-1' })
    await settle()
    expect(service.get(theirs.id).workstream.members).toEqual([])
  })

  it('reports the changes captured before a local removal', async () => {
    let afterRemoval = false
    const service = build(0, () => (afterRemoval ? 0 : 4))
    const source = new FakeLifecycleSource()
    observeWorktreeRemovals(source, service)
    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    await service.attachMember(created.id, { hostId: 'local', workspaceKey: WEB })

    await service.captureRemovalEvidence({ worktreeId: WEB_ID, hostId: 'local' })
    afterRemoval = true
    source.emit({ kind: 'removed', worktreeId: WEB_ID })
    await settle()

    const record = service.get(created.id).workstream
    expect(record.members).toEqual([])
    expect(record.activity.at(-1)?.summary).toBe(`Removed ${WEB} (4 modified files discarded)`)
  })

  it('never captures a member on another host', async () => {
    let reads = 0
    const service = build(0, () => (reads += 1))
    const source = new FakeLifecycleSource()
    observeWorktreeRemovals(source, service)
    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    await service.attachMember(created.id, { hostId: 'ssh:box', workspaceKey: WEB })

    await service.captureRemovalEvidence({ worktreeId: WEB_ID, hostId: 'ssh:box' })
    source.emit({ kind: 'removed', worktreeId: WEB_ID })
    await settle()

    expect(reads).toBe(0)
    expect(service.get(created.id).workstream.members.map((member) => member.hostId)).toEqual([
      'ssh:box'
    ])
  })

  it('does not let a hostless removal detach a member on another host', async () => {
    const service = build(0)
    const source = new FakeLifecycleSource()
    observeWorktreeRemovals(source, service)
    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    await service.attachMember(created.id, { hostId: 'ssh:box', workspaceKey: WEB })
    await service.captureRemovalEvidence({ worktreeId: WEB_ID, hostId: 'ssh:box' })

    source.emit({ kind: 'removed', worktreeId: WEB_ID })
    await settle()

    expect(service.get(created.id).workstream.members).toHaveLength(1)
  })

  it('drops a capture once its removal is noted, so it cannot describe a later removal', async () => {
    let dirtyFiles = 4
    const service = build(0, () => dirtyFiles)
    const source = new FakeLifecycleSource()
    observeWorktreeRemovals(source, service)
    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    await service.attachMember(created.id, { hostId: 'local', workspaceKey: WEB })
    await service.captureRemovalEvidence({ worktreeId: WEB_ID, hostId: 'local' })
    source.emit({ kind: 'removed', worktreeId: WEB_ID })
    await settle()

    dirtyFiles = 1
    await service.attachMember(created.id, { hostId: 'local', workspaceKey: WEB })
    source.emit({ kind: 'removed', worktreeId: WEB_ID })
    await settle()

    expect(service.get(created.id).workstream.activity.at(-1)?.summary).toBe(
      `Removed ${WEB} (1 modified files discarded)`
    )
  })

  it('replaces the capture of a failed removal when the worktree is captured again', async () => {
    let dirtyFiles = 4
    const service = build(0, () => dirtyFiles)
    const source = new FakeLifecycleSource()
    observeWorktreeRemovals(source, service)
    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    await service.attachMember(created.id, { hostId: 'local', workspaceKey: WEB })
    await service.captureRemovalEvidence({ worktreeId: WEB_ID, hostId: 'local' })

    dirtyFiles = 2
    await service.captureRemovalEvidence({ worktreeId: WEB_ID, hostId: 'local' })
    source.emit({ kind: 'removed', worktreeId: WEB_ID })
    await settle()

    expect(service.get(created.id).workstream.activity.at(-1)?.summary).toBe(
      `Removed ${WEB} (2 modified files discarded)`
    )
  })

  it('captures nothing for a worktree that is not a member', async () => {
    let reads = 0
    const service = build(0, () => (reads += 1))
    await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })

    await service.captureRemovalEvidence({ worktreeId: WEB_ID, hostId: 'local' })

    expect(reads).toBe(0)
  })

  it('notes a removal seen from another host without claiming a change count', async () => {
    const service = build(5)
    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    await service.attachMember(created.id, { hostId: 'runtime:env-1', workspaceKey: WEB })

    await service.noteWorktreeRemoved(WEB_ID, 'runtime:env-1', { changesUnknown: true })

    expect(service.get(created.id).workstream.activity.at(-1)?.summary).toBe(
      `Removed ${WEB} (discarded changes unknown)`
    )
  })
})
