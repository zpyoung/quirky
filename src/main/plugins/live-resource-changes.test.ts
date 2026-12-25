import { expect, it } from 'vitest'
import {
  applyResourceFrame,
  type ResourceChange,
  type ResourceRecord,
  type ResourceSnapshot,
  type ResourceView
} from '../../packages/plugin-sdk/live-resources'
import { SAVED_BUILD_ADDRESS } from '../../packages/plugin-sdk/live-resources-fixtures'
import { LiveResourceChanges, type ResourcePosition } from './live-resource-changes'

const address = { ...SAVED_BUILD_ADDRESS, version: 1 as const }
const step = (id: string, status: string): ResourceRecord => ({ id, value: { status } })
const envelope = (revision: number) => ({
  contract: 1 as const,
  address,
  expiresAt: 1_000,
  cursor: { schema: address.schema, epoch: 'e1', revision },
  freshness: { observedAt: revision, staleAt: null },
  coverage: { state: 'complete' as const, missing: [] },
  health: { state: 'healthy' as const, reason: null }
})
const snapshot = (
  revision: number,
  records: ResourceRecord[],
  reset: ResourceSnapshot['reset'] = null
): ResourceSnapshot => ({ ...envelope(revision), kind: 'snapshot', reset, records })
const change = (
  base: number,
  revision: number,
  changed: ResourceRecord[],
  removed: string[] = []
): ResourceChange => ({ ...envelope(revision), kind: 'change', base, changed, removed })

/** Applies frames with the reader's own SDK rules, so a frame it would refuse fails the test. */
function reader(changes: LiveResourceChanges) {
  let position: ResourcePosition = { cursor: null, run: null, seen: -1 }
  let view: ResourceView | null = null
  return {
    take() {
      const next = changes.after(position)
      if (!next) {
        return null
      }
      const result = applyResourceFrame(view, next.frame, { resource: address, schemas: [1] })
      if (result.status !== 'updated') {
        throw new Error(result.reason)
      }
      position = next.position
      view = result.view
      return next.frame
    },
    records: () => Object.fromEntries(view?.records ?? [])
  }
}

function started(records: ResourceRecord[]) {
  const changes = new LiveResourceChanges()
  expect(changes.accept(snapshot(1, records))).toBeNull()
  const slow = reader(changes)
  slow.take()
  return { changes, slow, prompt: reader(changes) }
}

const accept = (changes: LiveResourceChanges, frame: ResourceSnapshot | ResourceChange) =>
  expect(changes.accept(frame)).toBeNull()

it('brings readers that are behind by different amounts to the same view', () => {
  const { changes, slow, prompt } = started([step('lint', 'queued'), step('test', 'queued')])
  accept(changes, change(1, 4, [step('lint', 'running')]))
  prompt.take()
  accept(changes, change(4, 5, [step('lint', 'passed')], ['test']))
  accept(changes, change(5, 9, [step('test', 'retried')]))

  expect(prompt.take()).toMatchObject({ kind: 'change', base: 4 })
  expect(slow.take()).toEqual(change(1, 9, [step('lint', 'passed'), step('test', 'retried')]))
  expect(slow.records()).toEqual({ lint: { status: 'passed' }, test: { status: 'retried' } })
  expect(prompt.records()).toEqual(slow.records())
  expect(slow.take()).toBeNull()
})

it('sends the whole view to a reader that missed more removals than are kept', () => {
  const steps = Array.from({ length: 300 }, (_, index) => step(`step-${index}`, 'done'))
  const { changes, slow, prompt } = started([...steps, step('last', 'queued')])
  steps.slice(0, 299).forEach(({ id }, index) => {
    accept(changes, change(index + 1, index + 2, [], [id]))
    if (index === 200) {
      prompt.take()
    }
  })
  const left = [steps[299], step('last', 'queued')]
  expect(slow.take()).toMatchObject({
    kind: 'snapshot',
    reset: 'cursor_compacted',
    records: left
  })
  expect(prompt.take()).toMatchObject({ kind: 'change', base: 202 })
  expect(prompt.records()).toEqual(slow.records())
})

it('never continues a view across a provider that went back and then passed it', () => {
  const { changes, slow } = started([step('lint', 'queued')])
  accept(changes, change(1, 6, [step('lint', 'passed'), step('ghost', 'passed')]))
  slow.take()
  accept(changes, snapshot(3, [step('lint', 'running')], 'cursor_ahead'))
  accept(changes, change(3, 8, [step('lint', 'failed')]))
  expect(slow.take()).toMatchObject({ kind: 'snapshot', reset: 'cursor_compacted' })
  expect(slow.records()).toEqual({ lint: { status: 'failed' } })
})

it('refuses small changes that add up to too large a view, and keeps the last good one', () => {
  const large = (id: string) => step(id, 'x'.repeat(200_000))
  const { changes, slow } = started([large('a')])
  accept(changes, change(1, 2, [large('b')]))
  expect(changes.accept(change(2, 3, [large('c')]))).toBe('too_large')
  slow.take()
  expect(Object.keys(slow.records())).toEqual(['a', 'b'])
  accept(changes, change(2, 4, [large('c')], ['a']))
})

it('refuses an answer that is older than the view', () => {
  const { changes, slow } = started([step('lint', 'queued')])
  accept(changes, change(1, 6, [step('lint', 'passed')]))
  expect(changes.accept(change(1, 3, [step('lint', 'running')]))).toBe('regressed')
  expect(changes.accept(snapshot(3, [], 'cursor_compacted'))).toBe('regressed')
  slow.take()
  expect(slow.records()).toEqual({ lint: { status: 'passed' } })
})
