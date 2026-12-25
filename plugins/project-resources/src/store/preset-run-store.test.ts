import { expect, it, vi } from 'vitest'
import { APP, prepareResourceCommands, TWIN } from '../fixtures/command-caller'
import { preparePresets, presetOf, stepId, terminal } from '../fixtures/saved-presets'

const { inStores, savePreset, fill } = preparePresets(prepareResourceCommands())
const WORKSPACE = 'worktree:repo-app::/work/app'
const REVIEWED = presetOf(terminal(2), terminal(1))

let runs = 0
function open(
  presetId: string,
  more: { workspaceKey?: string; status?: 'pending' | 'reused' } = {}
) {
  const { workspaceKey = WORKSPACE, status = 'pending' } = more
  const id = `run-${++runs}`
  inStores(({ presetRuns }) =>
    presetRuns.create(
      {
        id,
        presetId,
        presetRevision: 1,
        definition: REVIEWED,
        workspaceKey,
        workspaceName: 'app',
        digest: 'a'.repeat(64),
        withdrawals: 3
      },
      [
        { stepId: stepId(2), status, reason: null, bindingRevision: null },
        { stepId: stepId(1), status: 'review', reason: null, bindingRevision: null }
      ]
    )
  )
  return id
}
const read = (id: string, projectKey = APP) =>
  inStores(
    ({ presetRuns }) => ({ run: presetRuns.find(id), steps: presetRuns.stepsOf(id) }),
    projectKey
  )

it('keeps what was reviewed when the preset is edited, and goes when it is deleted', () => {
  const presetId = savePreset(...REVIEWED.steps)
  const id = open(presetId)
  inStores(({ presets }) =>
    presets.update(presetId, 1, { name: 'Other', definition: presetOf(terminal(3)) })
  )
  expect(read(id)).toMatchObject({
    run: { presetId, presetRevision: 1, definition: REVIEWED, withdrawals: 3 },
    steps: [
      { stepId: stepId(2), status: 'pending' },
      { stepId: stepId(1), status: 'review' }
    ]
  })
  expect(read(id, TWIN)).toEqual({ run: null, steps: [] })

  fill({ presetId, workspaceKey: WORKSPACE }, terminal(1))
  inStores(({ presets }) => presets.remove(presetId, 2))
  expect(read(id)).toEqual({ run: null, steps: [] })
  expect(
    inStores(({ presetSlots }) => presetSlots.of({ presetId, workspaceKey: WORKSPACE }).size)
  ).toBe(1)
})

it('changes a step only from what the caller read', () => {
  const id = open(savePreset(...REVIEWED.steps))
  const change = (status: 'pending' | 'sending', next: 'sending' | 'skipped') =>
    inStores(({ presetRuns }) =>
      presetRuns.changeStep(
        id,
        { stepId: stepId(2), status },
        { status: next, reason: next === 'skipped' ? 'offline' : null }
      )
    )
  expect(change('pending', 'sending')).toBe(true)
  expect(change('pending', 'sending')).toBe(false)
  expect(change('sending', 'skipped')).toBe(true)
  expect(read(id).steps).toMatchObject([
    { status: 'skipped', reason: 'offline' },
    { status: 'review', reason: null }
  ])
})

it('keeps the 10 newest runs of a preset in each workspace', () => {
  // All in one millisecond, so only the order in which they were saved tells them apart.
  vi.useFakeTimers({ toFake: ['Date'], now: 1790000000000 })
  const presetId = savePreset(...REVIEWED.steps)
  const elsewhere = open(presetId, { workspaceKey: 'folder:notes' })
  const ids = Array.from({ length: 12 }, () => open(presetId))
  expect(ids.map((id) => read(id).run !== null)).toEqual([
    false,
    false,
    ...Array.from({ length: 10 }, () => true)
  ])
  expect(read(ids[0]!).steps).toEqual([])
  expect(read(elsewhere).steps).toHaveLength(2)
})

it('names a run that did not finish, unless a later one took its place', () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 1790000000000 })
  const unfinished = () => inStores(({ presetRuns }) => presetRuns.unfinished().map(({ id }) => id))
  const presetId = savePreset(...REVIEWED.steps)
  const inFolder = open(presetId, { workspaceKey: 'folder:notes' })
  const first = open(presetId)
  expect(unfinished()).toEqual([first, inFolder])
  open(presetId, { status: 'reused' })
  expect(unfinished()).toEqual([inFolder])
})
