import { expect, it } from 'vitest'
import { z } from 'zod'
import { approvedCatalog } from '../../../src/main/plugins/plugin-project-scopes'
import { recoveryHosts, type PluginRecoveryHost } from './plugin-recovery-host'
import {
  createPipeline,
  LOCAL_FOLDER,
  LOCAL_WORKTREE,
  onlyRun,
  runBackgroundWork,
  PIPELINE,
  type WorkTarget
} from './plugin-work-routes'
import { countWork, readRuns, readWorkstreams } from './work-counters'
import { PipelinesDb } from '../../../plugins/pipelines/src/store/pipelines-db'
import { DefinitionLibrary } from '../../../plugins/pipelines/src/library/definition-library'

const openHost = recoveryHosts()

/** The host's catalog once the Git project's only worktree is deleted. */
function catalogWithoutWorktree() {
  return approvedCatalog(
    {
      projects: [{ id: 'service', displayName: 'Service', sourceRepoIds: ['service-repo'] }],
      repos: [{ id: 'service-repo', projectGroupId: null }],
      groups: [],
      folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
      worktrees: []
    },
    [LOCAL_FOLDER.projectKey, LOCAL_WORKTREE.projectKey]
  )
}

const ok = <T extends z.ZodType>(value: T) => z.object({ ok: z.literal(true), value })
const issue = z.looseObject({ uid: z.string(), id: z.string(), revision: z.number() })
const listed = z.object({ id: z.string(), revision: z.number(), digest: z.string() })
const intent = z.looseObject({
  status: z.string(),
  digest: z.string().optional(),
  reason: z.string().optional()
})

async function issues(host: PluginRecoveryHost, target: WorkTarget, name: string, input = {}) {
  const projectKey = target.projectKey
  return host.invoke('issues', 'panel.action', { projectKey, name, input })
}

async function fileIssue(host: PluginRecoveryHost, target: WorkTarget) {
  const created = await host.invoke('issues', 'create', {
    target: { project: target.projectKey },
    kind: 'bug',
    status: 'todo',
    title: 'Selection lost after reconnect'
  })
  return ok(z.looseObject({ issue })).parse(created).value.issue
}

async function readIssue(host: PluginRecoveryHost, target: WorkTarget, id: string) {
  const shown = await issues(host, target, 'show', { id })
  return ok(z.looseObject({ issue: z.looseObject({ status: z.string() }) })).parse(shown).value
    .issue
}

async function pipeline(host: PluginRecoveryHost, target: WorkTarget) {
  const page = await issues(host, target, 'pipeline.list')
  const found = ok(z.looseObject({ items: z.array(listed.loose()) }))
    .parse(page)
    .value.items.find((item) => item.id === PIPELINE)!
  return listed.parse(found)
}

async function plan(
  host: PluginRecoveryHost,
  target: WorkTarget,
  filed: z.infer<typeof issue>,
  change: { operationId?: string; definition?: z.infer<typeof listed> } = {}
) {
  return issues(host, target, 'start.plan', {
    uid: filed.uid,
    revision: filed.revision,
    operationId: change.operationId ?? 'start-1',
    workspace: target.workspaceId,
    provider: 'quirky.pipelines',
    definition: change.definition ?? (await pipeline(host, target))
  })
}

async function reviewed(host: PluginRecoveryHost, target: WorkTarget) {
  await createPipeline(host, target.projectKey)
  const filed = await fileIssue(host, target)
  const { digest } = ok(intent).parse(await plan(host, target, filed)).value
  const approve = async () =>
    ok(intent).parse(await issues(host, target, 'start.approve', { digest })).value
  return { filed, approve }
}

/** Approves, then exits the host once Workstreams has taken the workspace. */
async function interrupt(host: PluginRecoveryHost, approve: () => Promise<unknown>) {
  const exited = host.boundaries.arm(
    'quirky.pipelines requests.send scope.acquire answered',
    'host'
  )
  void approve().catch(() => undefined)
  await exited
  host.restart()
}

function editDefinition(host: PluginRecoveryHost, target: WorkTarget): void {
  const db = new PipelinesDb(host.dataDirectory('pipelines'))
  try {
    const library = new DefinitionLibrary(db)
    const current = library.get(target.projectKey, PIPELINE)!
    const next = structuredClone(current.definition!)
    next.stages[0]!.prompt = 'UNREVIEWED INSTRUCTIONS'
    library.saveDefinition(target.projectKey, {
      definition: next,
      expectedRevision: current.revision,
      actor: 'owner'
    })
  } finally {
    db.db.close()
  }
}

const held = (host: PluginRecoveryHost, target: WorkTarget) =>
  readWorkstreams(host, target.projectKey).filter((scope) => scope.status !== 'archived')

async function expectStartable(host: PluginRecoveryHost, target: WorkTarget) {
  const filed = await fileIssue(host, target)
  const { digest } = ok(intent).parse(
    await plan(host, target, filed, { operationId: 'start-2' })
  ).value
  expect(
    ok(intent).parse(await issues(host, target, 'start.approve', { digest })).value
  ).toMatchObject({ status: 'applied' })
}

it.each([
  { name: 'folder', target: LOCAL_FOLDER },
  { name: 'worktree', target: LOCAL_WORKTREE }
])('gives the $name back when an interrupted start is refused as expired', async ({ target }) => {
  const host = await openHost()
  const { approve } = await reviewed(host, target)
  await interrupt(host, approve)
  expect(held(host, target)).toHaveLength(1)
  host.advance(11 * 60_000)

  expect(await approve()).toMatchObject({ status: 'refused', reason: 'approval_expired' })
  expect(held(host, target)).toEqual([])
  await expectStartable(host, target)
})

it('gives the workspace back when the pipeline changed during an interrupted start', async () => {
  const host = await openHost()
  const { approve } = await reviewed(host, LOCAL_WORKTREE)
  await interrupt(host, approve)
  editDefinition(host, LOCAL_WORKTREE)

  expect(await approve()).toMatchObject({ status: 'refused', reason: 'definition_mismatch' })
  expect(held(host, LOCAL_WORKTREE)).toEqual([])
  await expectStartable(host, LOCAL_WORKTREE)
})

it('keeps an interrupted start open while Workstreams cannot release it', async () => {
  const host = await openHost()
  const { approve } = await reviewed(host, LOCAL_WORKTREE)
  await interrupt(host, approve)
  host.advance(11 * 60_000)
  const restore = host.remove('workstreams')

  expect(await approve()).toMatchObject({ status: 'uncertain' })
  restore()
  expect(await approve()).toMatchObject({ status: 'refused' })
  expect(held(host, LOCAL_WORKTREE)).toEqual([])
  await expectStartable(host, LOCAL_WORKTREE)
})

it('releases the workspace of an expired start that was never checked', async () => {
  const host = await openHost()
  const { approve } = await reviewed(host, LOCAL_WORKTREE)
  const provides = host.plugin('pipelines').manifest.contributes.provides!
  await interrupt(host, approve)
  const start = provides.find((route) => route.name === 'runs.start' && route.version === 2)!
  // Pipelines no longer offering version 2, so Issues settles a start whose scope it cannot see.
  start.version = 3
  host.restart()
  expect(await approve()).toMatchObject({ status: 'refused', reason: 'incompatible' })
  expect(held(host, LOCAL_WORKTREE)).toHaveLength(1)

  start.version = 2
  host.restart()
  host.advance(11 * 60_000)
  await runBackgroundWork(host)

  expect(held(host, LOCAL_WORKTREE)).toEqual([])
  await expectStartable(host, LOCAL_WORKTREE)
})

it('runs the reviewed version of a pipeline saved while the workspace is taken', async () => {
  const host = await openHost()
  const { approve } = await reviewed(host, LOCAL_WORKTREE)
  const approved = await pipeline(host, LOCAL_WORKTREE)
  const taking = host.boundaries.hold('quirky.pipelines requests.send scope.acquire answered')
  const approving = approve()
  await taking.reached
  editDefinition(host, LOCAL_WORKTREE)
  taking.release()

  expect(await approving).toMatchObject({ status: 'applied' })
  expect(onlyRun(host, LOCAL_WORKTREE.projectKey)).toMatchObject({
    definitionDigest: approved.digest
  })
  expect(JSON.stringify(onlyRun(host, LOCAL_WORKTREE.projectKey))).not.toContain('UNREVIEWED')
})

it('settles an unconfirmed start after its worktree is removed', async () => {
  const host = await openHost()
  const { approve } = await reviewed(host, LOCAL_WORKTREE)
  const lost = host.boundaries.arm('agent.launchReplay performed', 'reply')
  expect(await approve()).toMatchObject({ status: 'uncertain', reason: 'agent_unconfirmed' })
  await lost
  const { runId } = onlyRun(host, LOCAL_WORKTREE.projectKey)
  await host.invoke('pipelines', 'panel.action', {
    projectKey: LOCAL_WORKTREE.projectKey,
    action: 'oneOff.stop',
    payload: { runId }
  })

  host.intercepts.set('quirky.issues projects.catalog', () => catalogWithoutWorktree())
  expect(await approve()).toMatchObject({ status: 'applied' })
})

it('keeps a refused agent refused after an exit during cleanup', async () => {
  const host = await openHost()
  const { filed, approve } = await reviewed(host, LOCAL_WORKTREE)
  host.intercepts.set('quirky.workstreams sessions.launch', () => ({
    status: 'refused',
    code: 'not_ready',
    reason: 'Claude is turned off.'
  }))
  const exited = host.boundaries.arm(
    'quirky.pipelines requests.send scope.release answered',
    'host'
  )
  void approve().catch(() => undefined)
  await exited
  host.restart()

  const outcome = await approve()
  expect(outcome).toMatchObject({ status: 'refused' })
  expect(outcome.reason).toContain('Claude is turned off.')
  expect(await readIssue(host, LOCAL_WORKTREE, filed.id)).toMatchObject({ status: 'todo' })
  expect(readRuns(host, LOCAL_WORKTREE.projectKey)).toMatchObject([{ status: 'stopped' }])
})

it('moves an issue edited while its agent was unconfirmed to in progress', async () => {
  const host = await openHost()
  const { filed, approve } = await reviewed(host, LOCAL_WORKTREE)
  const lost = host.boundaries.arm('agent.launchReplay performed', 'reply')
  expect(await approve()).toMatchObject({ status: 'uncertain' })
  await lost
  await issues(host, LOCAL_WORKTREE, 'update', {
    id: filed.id,
    ifRevision: filed.revision,
    description: 'More detail'
  })
  host.agents.deliverLaunchEvidence()
  await runBackgroundWork(host)

  expect(await approve()).toMatchObject({ status: 'applied' })
  expect(await readIssue(host, LOCAL_WORKTREE, filed.id)).toMatchObject({ status: 'in_progress' })
})

it('refuses a plan for a pipeline edited since it was listed', async () => {
  const host = await openHost()
  await createPipeline(host, LOCAL_WORKTREE.projectKey)
  const definition = await pipeline(host, LOCAL_WORKTREE)
  const filed = await fileIssue(host, LOCAL_WORKTREE)
  editDefinition(host, LOCAL_WORKTREE)

  expect(await plan(host, LOCAL_WORKTREE, filed, { definition })).toMatchObject({
    ok: false,
    details: { reason: 'definition_mismatch' }
  })
})

it('plans without a preflight answer when reading the workspace takes too long', async () => {
  const host = await openHost()
  await createPipeline(host, LOCAL_WORKTREE.projectKey)
  const definition = await pipeline(host, LOCAL_WORKTREE)
  const filed = await fileIssue(host, LOCAL_WORKTREE)
  host.intercepts.set('quirky.pipelines executionSnapshots.readState', () => new Promise(() => {}))

  expect(await plan(host, LOCAL_WORKTREE, filed, { definition })).toMatchObject({
    ok: true,
    value: { status: 'pending' }
  })
}, 60_000)

it('names the pipelines a folder cannot run', async () => {
  const host = await openHost()
  await createPipeline(host, LOCAL_FOLDER.projectKey, 'feature')

  expect(
    await issues(host, LOCAL_FOLDER, 'pipeline.list', { workspace: LOCAL_FOLDER.workspaceId })
  ).toMatchObject({ value: { blocked: expect.arrayContaining([PIPELINE]) } })
})

it('says Workstreams is the cause when it is turned off before approval', async () => {
  const host = await openHost()
  const { approve } = await reviewed(host, LOCAL_WORKTREE)
  host.remove('workstreams')

  expect(await approve()).toMatchObject({ status: 'refused', reason: 'workstreams_required' })
  expect(countWork(host, LOCAL_WORKTREE.projectKey)).toMatchObject({ runsCreated: 0 })
})
