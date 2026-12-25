import { beforeEach, expect, it, vi } from 'vitest'
import { prepareResourceCommands, TWIN } from '../fixtures/command-caller'
import { preparePresets, presetOf, stepId, terminal } from '../fixtures/saved-presets'

const { inStores, savePreset, fill } = preparePresets(prepareResourceCommands())
const NOW = 1790000000000
const DAY_MS = 24 * 60 * 60 * 1000
const STEP = stepId(1)

let place: { presetId: string; workspaceKey: string }
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  place = { presetId: savePreset(terminal(1)), workspaceKey: 'worktree:repo-app::/work/app' }
})

const slot = () => inStores(({ presetSlots }) => presetSlots.of(place).get(STEP) ?? null)
const claim = (
  seen: ReturnType<typeof slot>,
  repeat = false,
  bindingRevision: number | null = null
) =>
  inStores(({ presetSlots }) => presetSlots.claim(place, STEP, seen, { bindingRevision, repeat }))
const settle = (claimed: NonNullable<ReturnType<typeof slot>>, state: 'held' | 'unknown') =>
  inStores(({ presetSlots }) => presetSlots.settle(place, claimed, state))

it('is saved before anything is sent, once for each workspace', () => {
  const first = claim(null)
  expect(first).toMatchObject({
    state: 'sending',
    operationId: expect.stringMatching(/^preset:[0-9a-f-]{36}$/),
    sentAt: NOW
  })
  expect(slot()).toEqual(first)
  expect(claim(null)).toBeNull()
  const elsewhere = { ...place, workspaceKey: 'folder:notes' }
  expect(fill(elsewhere, terminal(1)).operationId).not.toBe(first?.operationId)
  expect(slot()).toEqual(first)
  expect(inStores(({ presetSlots }) => presetSlots.of(place).size, TWIN)).toBe(0)
})

it('goes to one of two runs that read it at the same moment', () => {
  const opened = fill(place, terminal(1))
  settle(opened, 'held')
  const seen = slot()
  const winner = claim(seen)
  expect(winner?.operationId).not.toBe(opened.operationId)
  expect(claim(seen)).toBeNull()
  expect(
    inStores(({ presetSlots }) => presetSlots.claimForStart(place, STEP, seen, 'stt_1'))
  ).toBeNull()
  expect(slot()).toEqual(winner)
})

it('repeats an unanswered request by its own name, and by its first time', () => {
  const lost = fill(place, terminal(1))
  settle(lost, 'unknown')
  vi.setSystemTime(NOW + DAY_MS)
  expect(claim(slot(), true)).toMatchObject({
    state: 'sending',
    operationId: lost.operationId,
    sentAt: NOW
  })
})

it('gives a resource that points elsewhere now another name', () => {
  const old = claim(null, false, 1)
  expect(claim(old, true, 2)).toMatchObject({ bindingRevision: 2 })
  expect(slot()?.operationId).not.toBe(old?.operationId)
})

it('is as it was before when the host opened nothing', () => {
  const putBack = (claimed: ReturnType<typeof slot>, before: ReturnType<typeof slot>) =>
    inStores(({ presetSlots }) => claimed && presetSlots.putBack(place, claimed, before))
  expect(putBack(claim(null), null)).toBe(true)
  expect(slot()).toBeNull()

  settle(fill(place, terminal(1)), 'held')
  const before = slot()
  const claimed = claim(before)
  expect(putBack(claimed, before)).toBe(true)
  expect(slot()).toEqual(before)
  // A late answer to a request that another run replaced changes nothing.
  const next = claim(before)
  expect(putBack(claimed, before)).toBe(false)
  expect(claimed && settle(claimed, 'held')).toBe(false)
  expect(slot()).toEqual(next)
})

it('holds one start of an agent at a time', () => {
  const start = (id: string, seen = slot()) =>
    inStores(({ presetSlots }) => presetSlots.claimForStart(place, STEP, seen, id))
  const first = start('stt_1')
  expect(first).toMatchObject({ startId: 'stt_1', operationId: null })
  expect(start('stt_2', null)).toBeNull()
  // Send again repeats the same start.
  vi.setSystemTime(NOW + 1000)
  expect(start('stt_1')).toMatchObject({ startId: 'stt_1', sentAt: NOW })
  expect(start('stt_2')).toMatchObject({ startId: 'stt_2', sentAt: NOW + 1000 })
  expect(start('stt_3', first)).toBeNull()
})

it('stays for 30 days after its preset was deleted', () => {
  fill(place, terminal(1))
  const kept = savePreset(terminal(1))
  const ofKept = { ...place, presetId: kept }
  fill(ofKept, terminal(1))
  const save = (revision: number) =>
    inStores(({ presets }) =>
      presets.update(kept, revision, { name: 'QA', definition: presetOf(terminal(1)) })
    )

  vi.setSystemTime(NOW + 40 * DAY_MS)
  inStores(({ presets }) => presets.remove(place.presetId, 1))
  expect(slot()).not.toBeNull()
  vi.setSystemTime(NOW + 69 * DAY_MS)
  save(1)
  expect(slot()).not.toBeNull()
  vi.setSystemTime(NOW + 71 * DAY_MS)
  save(2)
  expect(slot()).toBeNull()
  expect(inStores(({ presetSlots }) => presetSlots.of(ofKept).size)).toBe(1)
})
