import { expect, it } from 'vitest'
import { BASE_COMMIT } from '../../../plugins/code-intelligence/src/fixtures/compared-sources'
import type { ObjectiveAction } from '../../shared/fork-heimdall-objective/objective-actions'
import type { ObjectivePlanTask } from '../../shared/fork-heimdall-objective/plan-schema'
import { ORCHESTRATION_WORKER_START_TASK_SPEC_MAX_BYTES } from '../../shared/orchestration-worker-start-prompt-budget'
import type { AnalyzerPluginHost } from '../behavior-review/analyzed-workspace'
import { indexedAnalyzer } from '../flow-queries/indexed-analyzer.test-fixture'
import { withFlowQueries } from './dispatch-flow-queries'

type Dispatch = Extract<ObjectiveAction, { kind: `dispatch-${string}` }>
type Store = Parameters<typeof withFlowQueries>[3]
type Binding = Parameters<typeof withFlowQueries>[2]

const BASELINE = {
  'src/save.ts': 'export function save(id) { if (id) { fetch(id) } }',
  'src/form.ts': "import { save } from './save'\nexport const submit = (id) => save(id)"
}
const CANDIDATE = {
  ...BASELINE,
  'src/save.ts': BASELINE['src/save.ts'].replace('if (id)', 'if (!id)')
}
const task: ObjectivePlanTask = {
  taskKey: 'a',
  title: 'Save',
  spec: 'Change how it saves',
  deps: [],
  criteria: [{ body: 'It saves', shellCheckable: false, checkCommand: null }],
  declaresDependencyChange: false,
  declaredPaths: ['src/save.ts', 'src/**']
}
const base = { visibility: 'local' as const, contentIdentity: 'content', evidenceKey: 'evidence' }
const planner: Dispatch = {
  ...base,
  kind: 'dispatch-planner',
  capability: 'plan',
  revisionNumber: 1,
  reason: 'initial'
}
const reviewer: Dispatch = {
  ...base,
  kind: 'dispatch-reviewer',
  capability: 'review',
  revisionId: 'revision-1'
}
const planReview: Dispatch = {
  ...base,
  kind: 'dispatch-plan-review',
  capability: 'review',
  target: { kind: 'revision', revisionId: 'revision-1' },
  round: 1
}
const worker: Dispatch = {
  ...base,
  kind: 'dispatch-node',
  capability: 'implement',
  revisionId: 'revision-1',
  taskKey: 'a',
  depsOrchestrationIds: []
}

const enrollment = {
  watcherId: 'watcher-1',
  repoId: 'r1',
  worktreeId: 'w1',
  workspacePath: '/workspace'
}

function binding(flowQueries?: boolean): Binding {
  return {
    contract: { workspaceKind: 'git', ...(flowQueries === undefined ? {} : { flowQueries }) },
    enrollment
  }
}

const store: Store = {
  getPlan: () => [task],
  getPlanPatch: () => null,
  listDispatches: () => [
    { revisionId: 'revision-1', baseCommit: 'd'.repeat(40), createdAtMs: 20 },
    { revisionId: 'revision-1', baseCommit: BASE_COMMIT, createdAtMs: 10 },
    { revisionId: 'revision-0', baseCommit: 'e'.repeat(40), createdAtMs: 1 }
  ]
}

async function setup() {
  const analyzer = indexedAnalyzer(CANDIDATE, { base: BASELINE })
  await analyzer.refresh({ tree: 'base', base: BASE_COMMIT })
  await analyzer.refresh()
  const specFor = (
    action: Dispatch,
    options: { flowQueries?: boolean; plugins?: AnalyzerPluginHost | null; from?: Store } = {}
  ) => {
    const { flowQueries = true, plugins = analyzer.plugins, from = store } = options
    return withFlowQueries('Do the work.', action, binding(flowQueries), from, async () => plugins)
  }
  const textOf = async (input: Record<string, unknown>) => {
    const { value } = Object(await analyzer.call('cited_summary', input))
    return String(value.text)
  }
  return { ...analyzer, specFor, textOf }
}

it('gives a reviewer the same comparison as the project tool, from the first lane on', async () => {
  const { specFor, textOf, workspaceId } = await setup()
  const spec = await specFor(reviewer)
  const text = await textOf({
    question: {
      ask: 'compare_behavior',
      before: { workspaceId, tree: 'base', base: BASE_COMMIT },
      after: { workspaceId },
      requireCurrent: true
    },
    maxBytes: 2800
  })
  expect(text).toContain('guard_inverted: src/save.ts save')
  expect(spec).toBe(
    `Do the work.\n\nWhat the source says changed since commit ${BASE_COMMIT} (read-only evidence, not a check or a verdict):\n${text}`
  )
  expect(await specFor(reviewer, { from: { ...store, listDispatches: () => [] } })).toContain(
    'no earlier version'
  )
})

it.each([
  ['a folder workspace', 'folder:f1', 'folder:f1'],
  ['a folder project', null, 'worktree:r1::/workspace']
])('compares the saved indexes of %s, which has no commits', async (_name, worktreeId, id) => {
  const analyzer = indexedAnalyzer(CANDIDATE, {
    kind: worktreeId ? 'folder' : 'git',
    workspaceId: id
  })
  const content = BASELINE['src/save.ts']
  await analyzer.refresh({ overlays: [{ relativePath: 'src/save.ts', version: '1', content }] })
  await analyzer.refresh()
  const spec = await withFlowQueries(
    'Do the work.',
    reviewer,
    {
      contract: { workspaceKind: 'folder', flowQueries: true },
      enrollment: { ...enrollment, worktreeId }
    },
    store,
    async () => analyzer.plugins
  )
  expect(spec).toContain('guard_inverted: src/save.ts save')
  expect(spec).not.toContain('since commit')
})

it('gives a plan reviewer what depends on the files the plan names', async () => {
  const { specFor, textOf, workspaceId, invokeCommand } = await setup()
  const text = await textOf({
    question: {
      ask: 'change_impact',
      index: { workspaceId },
      start: { path: 'src/save.ts' },
      depth: 2
    },
    maxBytes: 1024
  })
  expect(text).toContain('src/form.ts')
  const spec = await specFor(planReview)
  expect(spec).toContain(text)
  // The pattern in the plan names no file to ask about.
  expect(invokeCommand).toHaveBeenCalledTimes(1)
})

it('tells a planner how to ask, without a map of the repository', async () => {
  const { specFor, invokeCommand } = await setup()
  const spec = await specFor(planner)
  expect(spec).toContain('quirky plugin tools quirky.code-intelligence --project project:p1')
  expect(spec).not.toContain('src/save.ts')
  expect(Buffer.byteLength(spec)).toBeLessThan(1024)
  expect(invokeCommand).not.toHaveBeenCalled()
})

it('leaves every prompt alone unless the objective asked, and a writing worker always', async () => {
  const { specFor, invokeCommand } = await setup()
  for (const action of [planner, planReview, reviewer, worker]) {
    expect(await specFor(action, { flowQueries: false })).toBe('Do the work.')
  }
  expect(await specFor(worker)).toBe('Do the work.')
  expect(invokeCommand).not.toHaveBeenCalled()
})

it('names the limitation and no command when the provider is absent', async () => {
  const { specFor } = await setup()
  for (const action of [planner, planReview, reviewer]) {
    const spec = await specFor(action, { plugins: null })
    expect(spec).toContain('Code Intelligence is not enabled on this host.')
    expect(spec).not.toMatch(/`|quirky plugin/)
  }
})

it('never makes a dispatch fail or grow past what a worker can start with', async () => {
  const { plugins } = await setup()
  const large = 'x'.repeat(ORCHESTRATION_WORKER_START_TASK_SPEC_MAX_BYTES - 100)
  expect(await withFlowQueries(large, reviewer, binding(true), store, async () => plugins)).toBe(
    large
  )
  const broken = async () => {
    throw new Error('no plugin service')
  }
  expect(await withFlowQueries('Work', reviewer, binding(true), store, broken)).toBe('Work')
})
