import { describe, expect, it } from 'vitest'
import { lookupOwnership, type OwnershipMap } from '../../packages/plugin-sdk/ownership'
import { OWNERSHIP_FIXTURE_MAP } from '../../packages/plugin-sdk/ownership-fixtures'
import {
  ownershipClaims,
  ownershipFindings,
  type AnsweredOwnership,
  type OwnershipClaim,
  type OwnershipTask
} from './ownership-assessment'
import { unsettledOwnershipFindings } from './ownership-decisions'
import {
  OwnershipDeclarationSchema,
  type DeclaredOwnership,
  type OwnershipDecision,
  type OwnershipFinding
} from './ownership-review-types'
import { OWNERSHIP_REPLAY_CASES } from './ownership-replay-cases'

const RUN_STORE = 'plugins/pipelines/src/engine/run-store.ts'
const ISSUES_CALLER = 'plugins/issues/src/workflows/workflow-providers.ts'
const RETRY = 'plugins/issues/src/workflows/launch-retry.ts'

function lookup(
  claims: readonly OwnershipClaim[],
  map: OwnershipMap = OWNERSHIP_FIXTURE_MAP,
  changedFiles: Record<string, string | null> = {}
): AnsweredOwnership {
  const { project, member } = map.scope
  const input = {
    kind: 'git-worktree',
    base: null,
    head: map.sourceRevision,
    changes: 'clean'
  } as const
  const answer = lookupOwnership(
    { version: 1, project, member, input, changes: claims.map(({ change }) => change) },
    {
      map,
      grant: { id: 'test', revision: '1', project, members: [member] },
      snapshot: {
        input,
        files: {
          ...Object.fromEntries(
            map.mechanisms.flatMap(({ authority }) =>
              authority.modules.map(({ path, digest }) => [path, digest])
            )
          ),
          ...changedFiles
        }
      }
    }
  )
  if (answer.status !== 'answered') {
    throw new Error(`Expected an answer, got ${JSON.stringify(answer)}`)
  }
  return answer
}

function assess(
  tasks: OwnershipTask[],
  changes: DeclaredOwnership[],
  options: {
    changedPaths?: string[]
    map?: OwnershipMap
    files?: Record<string, string | null>
    unanswered?: true
  } = {}
): OwnershipFinding[] {
  const claims = ownershipClaims({
    tasks,
    declaration: { version: 1, changes },
    changedPaths: options.changedPaths ?? null
  })
  return ownershipFindings({
    tasks,
    claims,
    answer: options.unanswered ? null : lookup(claims, options.map, options.files)
  })
}

const asks = (findings: OwnershipFinding[]) =>
  findings.filter(({ level }) => level !== 'note').map(({ code }) => code)
const retryTask: OwnershipTask = { taskKey: 'retry', deps: [], declaredPaths: [RETRY] }
const retry: DeclaredOwnership = {
  taskKey: 'retry',
  behavior: 'lost-launch-recovery',
  role: 'writer',
  paths: [RETRY]
}

function accept(finding: OwnershipFinding): OwnershipDecision {
  const { detail: _detail, level, ...scope } = finding
  if (level === 'note') {
    throw new Error('A note needs no decision')
  }
  return { ...scope, level, approvalEventId: 'event-1', approvedBy: 'owner', decidedAtMs: 1 }
}

describe('ownership of a plan and its diff', () => {
  it.each(OWNERSHIP_REPLAY_CASES)('$name', ({ tasks, changes, changedPaths, asks: expected }) => {
    expect(asks(assess(tasks, changes, { changedPaths }))).toEqual(expected)
  })

  it('objects to no clean case, and misses only the duplicate nobody declared', () => {
    const results = OWNERSHIP_REPLAY_CASES.map((entry) => {
      const found = assess(entry.tasks, entry.changes, { changedPaths: entry.changedPaths })
      return {
        ...entry,
        objects: found.some(({ level }) => level === 'objection'),
        asked: asks(found)
      }
    })
    const clean = results.filter(({ truth }) => truth === 'clean')
    const duplicates = results.filter(({ truth }) => truth === 'duplicate')

    expect(clean.filter(({ objects }) => objects)).toEqual([])
    // Asking who should own a new or ambiguous mechanism is the cost of the check, so count it.
    expect(clean.filter(({ asked }) => asked.length > 0)).toHaveLength(2)
    expect(duplicates.filter(({ asked }) => asked.length === 0).map(({ name }) => name)).toEqual([
      'a second retry the plan does not declare'
    ])
  })

  it('points a duplicate at the writer that already exists, with every task and file involved', () => {
    const [lostLaunch] = OWNERSHIP_REPLAY_CASES
    const [finding] = assess(lostLaunch.tasks, lostLaunch.changes)

    expect(finding).toMatchObject({
      code: 'duplicate-writer',
      mechanism: { id: 'pipelines.launch-receipt', revision: 2 },
      taskKeys: ['issues-retry', 'pipelines-retry'],
      paths: [RETRY, 'plugins/pipelines/src/engine/launch-retry.ts']
    })
    expect(finding?.detail).toContain(RUN_STORE)
  })

  it('asks about a mapping whose writer moved, and still sees two writers behind it', () => {
    const second = { ...retryTask, taskKey: 'again', declaredPaths: ['plugins/issues/again.ts'] }
    const findings = assess(
      [retryTask, second],
      [retry, { ...retry, taskKey: 'again', paths: ['plugins/issues/again.ts'] }],
      { files: { [RUN_STORE]: null } }
    )

    expect(asks(findings)).toEqual(['duplicate-writer', 'stale-mapping'])
  })

  it('still finds two writers of one behavior when nobody can answer', () => {
    const tasks = [retryTask, { ...retryTask, taskKey: 'again' }]
    const changes = [retry, { ...retry, taskKey: 'again' }]

    expect(asks(assess(tasks, changes, { unanswered: true }))).toEqual(['duplicate-writer'])
  })

  it.each([
    ['store', 'left', 'right'],
    ['left', 'store', 'right']
  ])('sees two parallel writers whatever order the plan lists them in (%s, %s, %s)', (...order) => {
    const deps: Record<string, string[]> = { store: [], left: ['store'], right: ['store'] }
    const receipt = { behavior: 'pipelines.launch-receipt', role: 'writer', paths: [RUN_STORE] }
    const [finding, ...others] = assess(
      order.map((taskKey) => ({ taskKey, deps: deps[taskKey], declaredPaths: [RUN_STORE] })),
      order.map((taskKey) => ({ ...receipt, taskKey, role: 'writer' as const }))
    )

    expect(finding).toMatchObject({ code: 'duplicate-writer', taskKeys: ['left', 'right'] })
    expect(others).toEqual([])
  })

  it('wants a dependency only when the consumer needs what the writer changes', () => {
    const tasks: OwnershipTask[] = [
      { taskKey: 'receipt', deps: [], declaredPaths: [RUN_STORE] },
      { taskKey: 'issues', deps: [], declaredPaths: [ISSUES_CALLER] }
    ]
    const consumer = { taskKey: 'issues', behavior: 'pipelines.launch-receipt' }
    const plan = (needsWriterResult: boolean, deps: string[]) =>
      assess(
        [tasks[0], { ...tasks[1], deps }],
        [
          { ...consumer, taskKey: 'receipt', role: 'writer', paths: [RUN_STORE] },
          { ...consumer, role: 'consumer', paths: [ISSUES_CALLER], needsWriterResult }
        ]
      ).map(({ code }) => code)

    expect(plan(true, [])).toEqual(['missing-dependency'])
    expect(plan(false, ['receipt'])).toEqual(['unneeded-dependency'])
    expect(plan(false, [])).toEqual([])
    expect(plan(true, ['receipt'])).toEqual([])
  })

  it('looks at the files a task really changed when it named none', () => {
    const findings = assess(
      [{ taskKey: 'retry', deps: [], territory: ['plugins/issues/**'] }],
      [{ taskKey: 'retry', behavior: 'lost-launch-recovery', role: 'consumer' }],
      { changedPaths: [RETRY] }
    )

    expect(asks(findings)).toEqual(['second-writer'])
  })

  it('looks at the file a second writer was built in, not only the one the plan named', () => {
    const built = 'plugins/issues/src/workflows/launch-recovery.ts'
    const task = { ...retryTask, territory: ['plugins/issues/**'] }
    const findings = assess([task], [retry], { changedPaths: [built, 'docs/notes.md'] })

    expect(findings).toMatchObject([
      { code: 'second-writer', paths: [built] },
      { code: 'unplanned-paths', paths: ['docs/notes.md'] }
    ])
  })

  it('can look up a new mechanism whose reason has line breaks', () => {
    const { changes } = OwnershipDeclarationSchema.parse({
      version: 1,
      changes: [
        { ...retry, behavior: 'archive', role: 'new', rationale: 'Nothing does it.\n\nYet.' }
      ]
    })

    expect(asks(assess([retryTask], changes))).toEqual(['new-mechanism'])
  })
})

describe('an accepted finding', () => {
  const [found] = assess([retryTask], [retry])
  const decisions = [accept(found)]
  const open = (findings: OwnershipFinding[]) =>
    unsettledOwnershipFindings({ findings }, decisions).map(({ code }) => code)

  it('stays settled while the rest of the plan changes', () => {
    const other = { taskKey: 'docs', deps: ['retry'], declaredPaths: ['docs/a.md'] }
    expect(open(assess([retryTask, other], [retry]))).toEqual([])
  })

  it('does not reach a renamed file', () => {
    const renamed = 'plugins/issues/src/workflows/launch-recovery.ts'
    const amended = { ...retryTask, declaredPaths: [renamed] }
    expect(open(assess([amended], [{ ...retry, paths: undefined }]))).toEqual(['second-writer'])
    // The declaration may still name the old file after an owner amendment.
    expect(open(assess([amended], [retry]))).toEqual(['second-writer'])
  })

  it('does not reach a later revision of the mechanism', () => {
    const map = {
      ...OWNERSHIP_FIXTURE_MAP,
      mechanisms: OWNERSHIP_FIXTURE_MAP.mechanisms.map((mechanism) => ({
        ...mechanism,
        revision: mechanism.revision + 1
      }))
    }
    expect(open(assess([retryTask], [retry], { map }))).toEqual(['second-writer'])
  })

  it('does not reach a second task that implements the same thing', () => {
    const again = { ...retryTask, taskKey: 'again' }
    expect(open(assess([retryTask, again], [retry, { ...retry, taskKey: 'again' }]))).toEqual([
      'duplicate-writer'
    ])
  })
})
