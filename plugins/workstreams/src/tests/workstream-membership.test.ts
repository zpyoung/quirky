import { afterEach, expect, it } from 'vitest'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { WorkstreamsDb } from '../store/workstreams-db'

const db = new WorkstreamsDb(':memory:')
afterEach(() => db.close())

it('keeps claims, revisions and worker associations atomic when attaching CLI work', async () => {
  const lifecycle = new WorkstreamLifecycle(db, {}, () => 1_800_000_000_000)
  const created = await lifecycle.create({
    operationId: 'create',
    projectKey: 'project:one',
    name: 'Days waiting'
  })
  const other = await lifecycle.create({
    operationId: 'other',
    projectKey: 'project:one',
    name: 'Other work'
  })
  if (created.status !== 'created' || other.status !== 'created') {
    throw new Error('Could not create workstreams')
  }
  const input = {
    projectKey: 'project:one',
    workstreamId: created.workstream.id,
    expectedRevision: created.workstream.revision,
    workspaceId: 'cli-work',
    hostId: 'local',
    label: 'Service',
    isFolder: false
  }
  const attached = lifecycle.attachMember(input)
  if (!attached.ok) {
    throw new Error(attached.reason)
  }
  const registered = lifecycle.attachMember({
    ...input,
    expectedRevision: attached.workstream.revision,
    repoId: 'service',
    branch: 'days-waiting',
    workers: [
      { sessionId: 'worker', agent: 'codex' },
      { sessionId: 'worker', agent: 'codex' }
    ]
  })
  if (!registered.ok) {
    throw new Error(registered.reason)
  }
  expect(registered.workstream.members).toEqual([
    expect.objectContaining({ repoId: 'service', branch: 'days-waiting', kind: 'attached' })
  ])
  expect(registered.workstream.sessions).toEqual([
    expect.objectContaining({
      sessionId: 'worker',
      memberKey: registered.workstream.members[0]?.memberKey,
      role: 'worker'
    })
  ])
  expect(registered.workstream.createdResources).toEqual([])
  const before = db.getWorkstream(input.projectKey, input.workstreamId)
  const current = { ...input, expectedRevision: registered.workstream.revision }
  expect(
    lifecycle.attachMember({ ...current, workers: [{ sessionId: 'worker', agent: 'codex' }] })
  ).toEqual({ ok: true, workstream: before })
  expect(
    lifecycle.attachMember({
      ...current,
      workspaceId: 'wrong-work',
      workers: [{ sessionId: 'worker', agent: 'codex' }]
    })
  ).toMatchObject({ ok: false, code: 'session_conflict' })
  expect(db.findWorkspaceHolder('wrong-work')).toBeNull()
  expect(lifecycle.attachMember({ ...current, hostId: 'ssh:other' })).toMatchObject({
    ok: false,
    code: 'host_mismatch'
  })
  expect(
    lifecycle.attachMember({
      ...current,
      workstreamId: other.workstream.id,
      expectedRevision: other.workstream.revision
    })
  ).toMatchObject({ ok: false, code: 'workspace_claimed' })
  expect(db.getWorkstream(input.projectKey, input.workstreamId)).toEqual(before)

  const restricted = lifecycle.createRestrictedScope({
    operationId: 'restricted',
    projectKey: input.projectKey,
    workspaceId: 'restricted-work',
    hostId: 'local',
    workspaceLabel: 'Restricted',
    goal: 'One task',
    workerLimit: 1
  })
  if (restricted.status !== 'created') {
    throw new Error(restricted.reason)
  }
  expect(
    lifecycle.attachMember({
      ...current,
      workstreamId: restricted.workstream.id,
      expectedRevision: restricted.workstream.revision
    })
  ).toMatchObject({ ok: false, code: 'expansion_forbidden' })
  expect(db.getWorkstream(input.projectKey, restricted.workstream.id)?.sessions).toEqual([])
})
