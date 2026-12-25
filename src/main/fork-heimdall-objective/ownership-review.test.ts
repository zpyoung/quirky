import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lookupOwnership, type OwnershipChange } from '../../packages/plugin-sdk/ownership'
import { OWNERSHIP_FIXTURE_MAP } from '../../packages/plugin-sdk/ownership-fixtures'
import { makeAttemptFingerprint } from '../../shared/fork-heimdall/attempt-fingerprint'
import { countOwnershipReview } from '../../shared/fork-heimdall-objective/ownership-decisions'
import type {
  DeclaredOwnership,
  OwnershipReviewMode
} from '../../shared/fork-heimdall-objective/ownership-review-types'
import type { ObjectivePlanTask } from '../../shared/fork-heimdall-objective/plan-schema'
import type { ObjectiveWorkspaceTarget } from './content-identity'
import { commitAll } from './objective-git-test-fixtures'
import { ObjectiveDatabase } from './objective-database'
import { ObjectiveStore } from './objective-store'
import { cleanupTemporaryDirectories } from './objective-temp-workspace-test-fixtures'
import type { OwnershipProvider } from './ownership-lookup'
import { DEFAULT_OWNERSHIP_MAP_PATH } from './ownership-review-mode'
import {
  createRequirementTrackingHost,
  planTask,
  requirementMapping,
  requirementResults,
  type WorkerAnswer
} from './requirement-tracking-test-host'

vi.mock('electron', () => ({}))

const RUN_STORE = 'plugins/pipelines/src/engine/run-store.ts'
const ISSUES_CALLER = 'plugins/issues/src/workflows/workflow-providers.ts'
const ISSUES_RETRY = 'plugins/issues/src/workflows/launch-retry.ts'
const PIPELINES_RETRY = 'plugins/pipelines/src/engine/launch-retry.ts'
const EXPORT = 'plugins/pipelines/src/history/run-archive-export.ts'

const temporaryDirectories: string[] = []
const hosts: { close(): void }[] = []

afterEach(async () => {
  hosts.splice(0).forEach((host) => host.close())
  await cleanupTemporaryDirectories(temporaryDirectories)
})

const sha256 = (content: string | Buffer) => createHash('sha256').update(content).digest('hex')
const MAP = {
  ...OWNERSHIP_FIXTURE_MAP,
  mechanisms: OWNERSHIP_FIXTURE_MAP.mechanisms.map((mechanism) => ({
    ...mechanism,
    authority: {
      ...mechanism.authority,
      modules: mechanism.authority.modules.map((module) => ({
        ...module,
        digest: sha256(`// ${module.path}\n`)
      }))
    }
  }))
}

type Plan = {
  tasks: ObjectivePlanTask[]
  /** Null for a planner that ignores the request to declare ownership. */
  ownership: DeclaredOwnership[] | null
}
type RunOptions = {
  mode: OwnershipReviewMode | null
  plan: Plan
  repaired?: Plan
  /** Files each implementer writes; its declared paths unless said otherwise. */
  writes?: Record<string, string[]>
  workspace?: 'folder' | 'git'
  provider?: OwnershipProvider
  /** The map file's content; false for none. */
  map?: unknown
  /** Files there before the run starts, in place of the default ones. */
  files?: Record<string, Buffer>
  tier?: 'express' | 'standard'
  requirements?: 'advisory' | 'enforced'
}

const writer = (taskKey: string, path: string): [ObjectivePlanTask, DeclaredOwnership] => [
  planTask(taskKey, { declaredPaths: [path], territory: ['plugins/**'] }),
  { taskKey, behavior: 'lost-launch-recovery', role: 'writer', paths: [path] }
]
const plan = (...entries: [ObjectivePlanTask, DeclaredOwnership][]): Plan => ({
  tasks: entries.map(([task]) => task),
  ownership: entries.map(([, declared]) => declared)
})
const TWO_RETRIES = plan(writer('issues', ISSUES_RETRY), writer('pipelines', PIPELINES_RETRY))
const CONSUMER: Plan = {
  tasks: [planTask('issues', { declaredPaths: [ISSUES_CALLER], territory: ['plugins/**'] })],
  ownership: [
    {
      taskKey: 'issues',
      behavior: 'pipelines.launch-receipt',
      role: 'consumer',
      paths: [ISSUES_CALLER],
      contracts: [{ plugin: 'quirky.pipelines', operation: 'operations.get', version: 1 }]
    }
  ]
}
const NEW_EXPORT: Plan = {
  tasks: [planTask('export', { declaredPaths: [EXPORT], territory: ['plugins/**'] })],
  ownership: [
    {
      taskKey: 'export',
      behavior: 'run-archive-export',
      role: 'new',
      paths: [EXPORT],
      rationale: 'Nothing exports archived runs today.'
    }
  ]
}

async function ownershipHost(options: RunOptions) {
  let root = ''
  let modePath = ''
  const reviewInputs: { ownership?: { findings: { level: string }[] } }[] = []
  const setMode = (mode: OwnershipReviewMode | null) =>
    mode === null
      ? rmSync(modePath, { force: true })
      : writeFileSync(modePath, JSON.stringify({ mode }))
  const write = (path: string, content: string | Buffer) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  const prepare = async (target: ObjectiveWorkspaceTarget, storage: string) => {
    root = target.workspacePath
    modePath = join(storage, 'fork-heimdall-objective', 'ownership-review.json')
    mkdirSync(dirname(modePath), { recursive: true })
    setMode(options.mode)
    for (const { authority } of MAP.mechanisms) {
      authority.modules.forEach(({ path }) => write(path, `// ${path}\n`))
    }
    if (options.map !== false) {
      write(DEFAULT_OWNERSHIP_MAP_PATH, JSON.stringify(options.map ?? MAP))
    }
    Object.entries(options.files ?? {}).forEach(([path, content]) => write(path, content))
    if (target.kind === 'git') {
      await commitAll(root, 'ownership map')
    }
  }
  const report = ({ tasks, ownership }: Plan) => ({
    plan: tasks,
    assumptions: [],
    ...(options.requirements
      ? {
          requirements: requirementMapping(
            1,
            Object.fromEntries(tasks.map(({ taskKey }) => [taskKey, ['R1']]))
          )
        }
      : {}),
    ...(options.mode === null || options.mode === 'off' || ownership === null
      ? {}
      : { ownership: { version: 1, changes: ownership } })
  })
  let current = options.plan
  const answer: WorkerAnswer = (action, prompt) => {
    switch (action.kind) {
      case 'dispatch-planner': {
        const isRepair = options.repaired !== undefined && reviewInputs.length > 0
        current = isRepair && options.repaired ? options.repaired : options.plan
        if (action.plannerMode !== 'repair') {
          return report(current)
        }
        const { ownership } = report(current)
        const kept = new Set(current.tasks.map(({ taskKey }) => taskKey))
        return {
          repair: {
            upsertTasks: current.tasks,
            dropTaskKeys: options.plan.tasks
              .map(({ taskKey }) => taskKey)
              .filter((taskKey) => !kept.has(taskKey))
          },
          assumptions: [],
          ...(ownership ? { ownership } : {})
        }
      }
      case 'dispatch-plan-review': {
        const path = /\/[^\s"\\]+\.plan-review-input\.json/u.exec(prompt)?.[0]
        const input = JSON.parse(readFileSync(path ?? '', 'utf8'))
        reviewInputs.push(input)
        const objects =
          options.repaired !== undefined &&
          input.ownership?.findings.some(({ level }: { level: string }) => level === 'objection')
        return {
          verdict: objects ? 'revise' : 'approve',
          assumptions: [],
          findings: objects
            ? [{ taskKey: 'issues', severity: 'blocking', body: `${RUN_STORE} already does this.` }]
            : [],
          summary: 'Compared with the writer.'
        }
      }
      case 'dispatch-node': {
        const task = current.tasks.find(({ taskKey }) => taskKey === action.taskKey)
        const filesModified = options.writes?.[action.taskKey] ?? task?.declaredPaths ?? []
        filesModified.forEach((path) => write(path, `// changed by ${action.taskKey}\n`))
        return {
          taskKey: action.taskKey,
          summary: 'Done.',
          filesModified,
          criteriaSelfAssessment: [{ criterionIndex: 0, result: 'pass', note: 'Checked.' }]
        }
      }
      default:
        return {
          verdict: 'approve',
          criteriaResults: current.tasks.map(({ taskKey }) => ({
            taskKey,
            criterionIndex: 0,
            result: 'pass',
            note: 'Checked.'
          })),
          summary: 'Every criterion passes.',
          ...requirementResults(prompt)
        }
    }
  }
  const host = await createRequirementTrackingHost({
    workspace: options.workspace ?? 'folder',
    contract: {
      objectiveText: 'Recover lost launches.',
      writeTerritory: ['plugins/**'],
      tier: options.tier ?? 'standard',
      ...(options.requirements ? { requirements: { version: 1, mode: options.requirements } } : {})
    },
    answer,
    prepare,
    ownershipProvider: options.provider ?? (async () => null),
    temporaryDirectories
  })
  hosts.push(host)
  return { ...host, host, reviewInputs, setMode }
}

type OwnershipHost = Awaited<ReturnType<typeof ownershipHost>>

async function heldApproval({ run }: OwnershipHost) {
  const { action, held } = await run()
  expect({ kind: action?.kind, held }).toEqual({
    kind: 'approve-ownership',
    held: 'awaiting-approval'
  })
  if (action?.kind !== 'approve-ownership') {
    throw new Error('Expected an ownership approval')
  }
  return action
}

const landed = ({ detail }: OwnershipHost) => detail().landing.length
const kinds = ({ entries }: OwnershipHost) =>
  entries.flatMap((entry) => (entry.kind === 'attempt' ? [String(entry.action.kind)] : []))
const history = ({ host }: OwnershipHost) => host.objectiveStore.ownership.history(host.watcherId)
const codes = (run: OwnershipHost) => [
  ...new Set(
    history(run).flatMap(({ findings }) =>
      findings.filter(({ level }) => level !== 'note').map(({ code }) => code)
    )
  )
]

describe('ownership review of a running objective', () => {
  it.each(['folder', 'git'] as const)(
    'changes nothing while off and only reports while advisory (%s)',
    async (workspace) => {
      const off = await ownershipHost({ mode: null, plan: TWO_RETRIES, workspace })
      const advisory = await ownershipHost({ mode: 'advisory', plan: TWO_RETRIES, workspace })
      await off.run()
      await advisory.run()

      expect(landed(off)).toBe(1)
      expect(kinds(advisory)).toEqual(kinds(off))
      expect(landed(advisory)).toBe(1)
      expect(codes(advisory)).toEqual(['duplicate-writer'])
      expect(advisory.dispatched[0].prompt).toContain(RUN_STORE)

      expect(off.dispatched.map(({ prompt }) => prompt).join('\n')).not.toMatch(/ownership/iu)
      expect(off.reviewInputs[0]).not.toHaveProperty('ownership')
      expect(history(off)).toEqual([])
      expect(off.host.objectiveStore.ownership.base(off.watcherId)).toBeNull()
    }
  )

  it.each(['folder', 'git'] as const)(
    'replaces two planned retries with a consumer of the existing lookup before any work (%s)',
    async (workspace) => {
      const run = await ownershipHost({
        mode: 'enforce',
        plan: TWO_RETRIES,
        repaired: CONSUMER,
        workspace
      })
      await run.run()

      expect(landed(run)).toBe(1)
      expect(kinds(run)).not.toContain('approve-ownership')
      expect(
        run.dispatched.flatMap(({ action }) =>
          action.kind === 'dispatch-node' ? [action.taskKey] : []
        )
      ).toEqual(['issues'])
      expect(
        countOwnershipReview({
          history: history(run),
          targets: history(run).slice(-1),
          decisions: []
        })
      ).toMatchObject({ objections: 1, withdrawn: 1, overruled: 0, questions: 0 })
    }
  )

  it('holds a duplicate until the owner accepts it, and starts no work before that', async () => {
    const run = await ownershipHost({ mode: 'enforce', plan: TWO_RETRIES })
    const approval = await heldApproval(run)

    expect(approval.summary).toContain('issues, pipelines')
    expect(approval.writers).toContain(RUN_STORE)
    expect(kinds(run)).not.toContain('dispatch-node')

    run.setMode('off')
    await run.run()
    expect(landed(run)).toBe(1)
  })

  it('drops an approval when the plan it was given for changes, and keeps the next one', async () => {
    const run = await ownershipHost({ mode: 'enforce', plan: NEW_EXPORT })
    const stale = await heldApproval(run)
    run.approve(stale)
    while (run.detail().revisions[0].status !== 'approved') {
      expect((await run.tick()).held).toBeUndefined()
    }
    const [revision] = run.detail().revisions
    const renamed = 'plugins/pipelines/src/history/run-export.ts'
    const amended = run.host.objectiveStore.amendRevision({
      watcherId: run.watcherId,
      revisionId: revision.id,
      amendedAtMs: 1,
      patch: {
        digest: 'renamed',
        attestation: 'Renamed the file',
        upsertTasks: [planTask('export', { declaredPaths: [renamed], territory: ['plugins/**'] })],
        dropTaskKeys: []
      }
    })
    expect(amended).toMatchObject({ ok: true })
    run.approve(stale)

    const current = await heldApproval(run)
    expect(current.digest).not.toBe(stale.digest)
    expect(kinds(run)).not.toContain('dispatch-node')
    run.approve(current)
    run.restart()
    await run.run()

    expect(landed(run)).toBe(1)
    expect(run.host.objectiveStore.ownership.decisions(run.watcherId)).toMatchObject([
      { code: 'new-mechanism', paths: [EXPORT] },
      {
        code: 'new-mechanism',
        rationale: 'Nothing exports archived runs today.',
        paths: expect.arrayContaining([renamed]),
        approvalEventId: expect.any(String)
      }
    ])
  })

  it('checks a repair before it reaches the approved plan', async () => {
    const run = await ownershipHost({ mode: 'enforce', plan: CONSUMER })
    while (run.detail().revisions[0]?.status !== 'approved') {
      expect((await run.tick()).held).toBeUndefined()
    }
    const [task, declared] = writer('retry', ISSUES_RETRY)
    const { objectiveStore } = run.host
    const patch = objectiveStore.ingestPlanPatch({
      watcherId: run.watcherId,
      revisionId: run.detail().revisions[0].id,
      dispatchId: 'repair-1',
      repairOrdinal: 1,
      report: { repair: { upsertTasks: [task], dropTaskKeys: [] }, assumptions: [] },
      createdAtMs: 1
    })
    objectiveStore.ownership.saveDeclaration(
      run.watcherId,
      { kind: 'patch', id: patch.id },
      { declaration: { version: 1, changes: [declared] }, problem: null }
    )

    const approval = await heldApproval(run)
    expect(approval).toMatchObject({ target: { kind: 'patch', id: patch.id } })
    expect(approval.summary).toContain('retry: This would be a second implementation')
    expect(run.detail().nodes.map(({ taskKey }) => taskKey)).toEqual(['issues'])
  })

  it.each(['folder', 'git'] as const)(
    'checks the finished diff, including a writer nobody planned to touch (%s)',
    async (workspace) => {
      const run = await ownershipHost({
        mode: 'enforce',
        plan: CONSUMER,
        writes: { issues: [ISSUES_CALLER, RUN_STORE] },
        workspace
      })
      const approval = await heldApproval(run)

      expect(approval.target.kind).toBe('diff')
      expect(approval.summary).toContain('outside every planned path')
      expect(landed(run)).toBe(0)
      run.approve(approval)
      await run.run()
      expect(landed(run)).toBe(1)
    }
  )

  it.each([
    ['express', 'approve-ownership', 0],
    ['standard', null, 1]
  ] as const)(
    'does not let the author of a shared writer be its only reviewer (%s)',
    async (tier, waiting, landings) => {
      const run = await ownershipHost({
        mode: 'enforce',
        plan: plan(writer('receipt', RUN_STORE)),
        tier
      })
      const { action } = await run.run()

      expect(action?.kind ?? null).toBe(waiting)
      expect(landed(run)).toBe(landings)
      expect(codes(run)).toEqual(tier === 'express' ? ['unreviewed-writer'] : [])
    }
  )

  it.each([
    ['enforced', null, 1, []],
    ['advisory', 'approve-ownership', 0, ['unreviewed-writer']]
  ] as const)(
    'counts the requirement reviewer of an express run as its independent review (%s)',
    async (requirements, waiting, landings, asked) => {
      const run = await ownershipHost({
        mode: 'enforce',
        plan: plan(writer('receipt', RUN_STORE)),
        tier: 'express',
        requirements
      })
      run.approve((await run.run()).action)
      const { action } = await run.run()

      expect(action?.kind ?? null).toBe(waiting)
      expect(landed(run)).toBe(landings)
      expect(codes(run)).toEqual(asked)
    }
  )

  it('asks when an enabled owner stops answering, and carries on once it is back', async () => {
    let isReachable = true
    const answer = (changes: readonly OwnershipChange[], commit: string | null) => {
      const { project, member } = MAP.scope
      const input = { kind: 'folder-manifest', manifest: sha256('folder') } as const
      const found = lookupOwnership(
        { version: 1, project, member, input, changes },
        {
          map: MAP,
          grant: { id: 'grant', revision: '1', project, members: [member] },
          snapshot: {
            input,
            files: Object.fromEntries(
              MAP.mechanisms.flatMap(({ authority }) =>
                authority.modules.map(({ path, digest }) => [path, digest])
              )
            )
          }
        }
      )
      if (found.status !== 'answered') {
        throw new Error('The provider fixture must answer')
      }
      return {
        version: 1,
        status: 'answered',
        basis: {
          map: found.basis.map,
          commit: commit ?? 'folder',
          grant: 'grant@1',
          records: 'r1'
        },
        changes: found.changes,
        mechanisms: found.mechanisms,
        references: [{ kind: 'decision', id: 'D-1', domain: 'pipelines', text: 'Use the lookup.' }]
      }
    }
    const provider: OwnershipProvider = async (_enrollment, { changes, commit }) => {
      if (!isReachable) {
        throw new Error('stale_generation')
      }
      return answer(changes, commit)
    }
    const run = await ownershipHost({ mode: 'enforce', plan: CONSUMER, provider })
    while (history(run).length === 0) {
      expect((await run.tick()).held).toBeUndefined()
    }
    expect(history(run)[0]).toMatchObject({
      source: 'provider',
      references: ['decision:pipelines:D-1']
    })

    isReachable = false
    run.advance(60_000)
    const approval = await heldApproval(run)
    expect(approval.summary).toContain('stale_generation')

    isReachable = true
    run.advance(60_000)
    await run.run()
    expect(landed(run)).toBe(1)
    expect(run.host.objectiveStore.ownership.decisions(run.watcherId)).toEqual([])
  })

  it.each([
    ['baseline_unread', []],
    ['malformed_query', ['owner-unavailable']]
  ])('lets the map answer when the owner is unavailable (%s)', async (reason, asked) => {
    const provider = async () => ({ version: 1, status: 'unavailable', reason })
    const run = await ownershipHost({ mode: 'advisory', plan: CONSUMER, provider })
    await run.run()

    expect(history(run).map(({ source }) => source)).toContain('map')
    expect(codes(run)).toEqual(asked)
  })

  it.each(['folder', 'git'] as const)(
    'compares a writer with the map by its stored bytes, whatever its encoding (%s)',
    async (workspace) => {
      const latin1 = Buffer.from('// caf\u00e9\n', 'latin1')
      const map = structuredClone(MAP)
      for (const module of map.mechanisms.flatMap(({ authority }) => authority.modules)) {
        module.digest = module.path === RUN_STORE ? sha256(latin1) : module.digest
      }
      const run = await ownershipHost({
        mode: 'advisory',
        plan: CONSUMER,
        map,
        files: { [RUN_STORE]: latin1 },
        workspace
      })
      await run.run()

      expect(codes(run)).toEqual([])
    }
  )

  it('never waits for a missing owner or mapping while advisory', async () => {
    const run = await ownershipHost({
      mode: 'advisory',
      plan: CONSUMER,
      map: false,
      provider: async () => {
        throw new Error('stale_generation')
      }
    })
    await run.run()

    expect(landed(run)).toBe(1)
    expect(codes(run)).toEqual(['owner-unavailable'])
  })

  it('treats a map the lookup would refuse as no map, without failing the run', async () => {
    const { mechanisms, ...rest } = MAP
    const run = await ownershipHost({
      mode: 'advisory',
      plan: CONSUMER,
      map: { ...rest, mechanisms: mechanisms.map(({ aliases: _aliases, ...entry }) => entry) }
    })
    await run.run()

    expect(landed(run)).toBe(1)
    expect(codes(run)).toEqual(['ownership-unknown'])
  })

  it('asks about a plan that declares nothing at all, once for the same tasks', async () => {
    const run = await ownershipHost({ mode: 'enforce', plan: { ...CONSUMER, ownership: null } })
    const approval = await heldApproval(run)
    expect(approval.summary).toContain('The plan declares no ownership')

    run.approve(approval)
    await run.run()
    expect(landed(run)).toBe(1)
  })

  it('asks the owner about a new draft once, however often the active plan is read with it', async () => {
    const provider = vi.fn<OwnershipProvider>(async () => null)
    const run = await ownershipHost({ mode: 'advisory', plan: CONSUMER, provider })
    while (run.detail().revisions[0]?.status !== 'approved') {
      await run.tick()
    }
    run.host.objectiveStore.ingestPlan({
      watcherId: run.watcherId,
      revisionNumber: 2,
      dispatchId: 'planner-2',
      report: { plan: NEW_EXPORT.tasks, assumptions: [] },
      digest: 'draft-2',
      createdAtMs: 1
    })
    provider.mockClear()
    const { kind, enrollment } = run
    await kind.read(enrollment(), { fresh: true })
    await kind.read(enrollment(), { fresh: true })

    expect(provider).toHaveBeenCalledTimes(1)
  })

  it('lets a repair that no longer fits the plan be rejected instead of waiting for ever', async () => {
    const run = await ownershipHost({ mode: 'enforce', plan: CONSUMER })
    while (run.detail().revisions[0]?.status !== 'approved') {
      await run.tick()
    }
    const { objectiveStore } = run.host
    const patch = objectiveStore.ingestPlanPatch({
      watcherId: run.watcherId,
      revisionId: run.detail().revisions[0].id,
      dispatchId: 'repair-1',
      repairOrdinal: 1,
      report: {
        repair: { upsertTasks: [planTask('retry', { deps: ['gone'] })], dropTaskKeys: [] },
        assumptions: []
      },
      createdAtMs: 1
    })
    let waiting = await run.tick()
    while (waiting.held === undefined) {
      waiting = await run.tick()
    }
    expect(waiting).toMatchObject({ action: { kind: 'apply-plan-patch' } })
    run.approve(waiting.action)
    await run.tick()

    expect(objectiveStore.getPlanPatch(patch.id)?.status).toBe('rejected')
  })

  it('asks again when saving an approval failed, instead of waiting for ever', async () => {
    const run = await ownershipHost({ mode: 'enforce', plan: TWO_RETRIES })
    const approval = await heldApproval(run)
    run.approve(approval)
    run.entries.push({
      eventId: 'failed-save',
      watcherId: run.watcherId,
      atMs: 1,
      origin: 'owner',
      class: 'fact',
      kind: 'attempt',
      attemptId: 'failed-save',
      fingerprint: makeAttemptFingerprint(
        approval.contentIdentity,
        approval.kind,
        approval.evidenceKey
      ),
      action: approval,
      state: 'settled',
      effect: 'not-landed',
      reason: 'database is locked'
    })

    run.approve(await heldApproval(run))
    await run.run()
    expect(landed(run)).toBe(1)
  })

  it('stores a plan and what it declares together or not at all', () => {
    const database = new ObjectiveDatabase(':memory:')
    hosts.push(database)
    const store = new ObjectiveStore(database)
    database.connection().exec(`CREATE TRIGGER full BEFORE INSERT ON ownership_declaration
        BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
    const plan = {
      watcherId: 'watcher-1',
      revisionNumber: 1,
      dispatchId: 'planner-1',
      report: { plan: TWO_RETRIES.tasks },
      digest: 'plan-1',
      createdAtMs: 1
    }
    const declared = {
      declaration: { version: 1 as const, changes: TWO_RETRIES.ownership ?? [] },
      problem: null
    }

    expect(() => store.ingestPlan(plan, undefined, declared)).toThrow('disk full')
    database.connection().exec('DROP TRIGGER full')
    const { revisionId } = store.ingestPlan(plan, undefined, declared)
    expect(store.ownership.declaration('watcher-1', revisionId)).toEqual(declared)
  })
})
