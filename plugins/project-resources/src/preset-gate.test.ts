import { beforeEach, expect, it } from 'vitest'
import { APP, PAGE, prepareResourceCommands } from './fixtures/command-caller'
import { WORKTREE } from './fixtures/planned-start'
import { preparePresets, resource, stepId, terminal } from './fixtures/saved-presets'
import type { RunStatus } from './preset-outcome'
import { passGate, type ReadPresets } from './preset-gate'
import type { ResourceEntry } from './resource-entry'
import type { PresetStep } from './workspace-preset'

const mac = prepareResourceCommands()
const { host, context } = mac
const { inStores, saveTarget, savePreset } = preparePresets(mac)

const RUN = 'run-1'
const OK = 'passed'
let plan: ResourceEntry
let presetId: string

const read: ReadPresets = async (work) => {
  const catalog = await context().projects.catalog()
  return inStores((stores) => work({ ...stores, catalog }))
}
const pass = (forStart: boolean) =>
  passGate(context(), { projectKey: APP, runId: RUN, forStart }, read).then(
    () => OK,
    (error: unknown) => (error instanceof Error && 'code' in error ? error.code : error)
  )

/** One run of a required file, an optional page and an optional terminal. */
beforeEach(async () => {
  plan = await saveTarget({ kind: 'project-path', path: 'plan.md', item: 'file' })
  const page = await saveTarget({ kind: 'url', url: PAGE })
  const steps: PresetStep[] = [
    resource(1, plan, { required: true }),
    resource(2, page),
    terminal(3)
  ]
  presetId = savePreset(...steps)
  inStores(({ presetRuns, presets }) =>
    presetRuns.create(
      {
        id: RUN,
        presetId,
        presetRevision: 1,
        definition: presets.requireRevision(presetId, 1).definition,
        workspaceKey: WORKTREE,
        workspaceName: 'app',
        digest: 'a'.repeat(64),
        withdrawals: 0
      },
      steps.map((step) => ({
        stepId: step.id,
        status: step.kind === 'resource' ? 'pending' : 'review',
        reason: null,
        bindingRevision: step.kind === 'resource' ? step.bindingRevision : null
      }))
    )
  )
  host.files.inspect.mockClear()
})

const mark = (n: number, from: RunStatus, status: RunStatus, reason: 'elsewhere' | null = null) =>
  inStores(({ presetRuns }) =>
    presetRuns.changeStep(RUN, { stepId: stepId(n), status: from }, { status, reason })
  )

it('lets a terminal or an agent start only when every required resource is open', async () => {
  expect(await pass(false)).toBe(OK)
  expect(await pass(true)).toBe('preset_blocked')
  mark(1, 'pending', 'unknown')
  expect(await pass(true)).toBe('preset_blocked')
  mark(1, 'unknown', 'reused', 'elsewhere')
  expect(await pass(true)).toBe('preset_blocked')
  mark(1, 'reused', 'reused')
  // The page never opened, but nothing requires it.
  expect(await pass(true)).toBe(OK)
})

it('looks again at what is required, although it was opened before', async () => {
  mark(1, 'pending', 'opened')
  expect(await pass(true)).toBe(OK)
  host.files.inspect.mockImplementation(async ({ references }) => ({
    results: references.map(() => ({ state: 'missing' }))
  }))
  expect(await pass(false)).toBe('preset_blocked')
  expect(await pass(true)).toBe('preset_blocked')
})

it('ends when a required resource was deleted or points elsewhere', async () => {
  mark(1, 'pending', 'opened')
  const next = await saveTarget({ kind: 'project-path', path: 'plan-2.md', item: 'file' })
  inStores(({ bindings, resources }) => {
    resources.remove(next.id)
    bindings.rebind(plan, next.source, { sighting: null, revision: null }, 'relinked')
  })
  expect(await pass(true)).toBe('preset_changed')
  inStores(({ resources }) => resources.remove(plan.id))
  expect(await pass(true)).toBe('preset_blocked')
})

it.each<[string, () => void]>([
  [
    'the preset was edited',
    () =>
      inStores(({ presets }) => {
        const { name, definition } = presets.requireRevision(presetId, 1)
        presets.update(presetId, 1, { name, definition })
      })
  ],
  ['the preset was deleted', () => inStores(({ presets }) => presets.remove(presetId, 1))],
  [
    'the project was taken back and approved again',
    () => {
      host.withdrawals = { [APP]: 1 }
    }
  ],
  [
    'the workspace was removed',
    () => {
      host.worktrees = []
    }
  ]
])('asks for a new preview after %s, and asks the host nothing', async (_name, change) => {
  change()
  expect(await pass(false)).toBe('preset_changed')
  expect(host.files.inspect).not.toHaveBeenCalled()
  expect(host.tabs.find).not.toHaveBeenCalled()
})
