import { expect, it } from 'vitest'
import { classifyChanges } from './loop-change-ownership'
import type { WorkspaceState, WorkspaceStep } from './loop-checkpoint-store'

/** A workspace state written out as its files, so the tree diff can be read off it. */
const state = (files: Record<string, string>): WorkspaceState => ({
  tree: JSON.stringify(files),
  outputs: null
})
const diff = async (before: string, after: string): Promise<string[]> => {
  const [a, b]: Record<string, string>[] = [JSON.parse(before), JSON.parse(after)]
  return [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])].filter(
    (path) => a?.[path] !== b?.[path]
  )
}
const step = (
  before: WorkspaceState,
  after: WorkspaceState | null,
  rest: Partial<WorkspaceStep> = {}
): WorkspaceStep => ({ before, after, others: [], saved: [], only: null, ...rest })

const start = state({ a: '1', b: '1' })
const worked = state({ a: '2', b: '1' })

it.each<[string, WorkspaceStep[], WorkspaceState, string]>([
  ['work inside a finished iteration', [step(start, worked)], worked, 'loop'],
  ['an edit between iterations', [step(start, start)], worked, 'other'],
  ['an edit on top of an iteration', [step(start, worked)], state({ a: '3', b: '1' }), 'mixed'],
  ['an iteration the app never saw end', [step(start, null)], worked, 'unknown'],
  [
    'an iteration beside another agent',
    [step(start, worked, { others: ['codex'] })],
    worked,
    'unknown'
  ],
  [
    'a file saved from an editor meanwhile',
    [step(start, worked, { saved: ['a'] })],
    worked,
    'mixed'
  ],
  ['a file changed beside a restore', [step(start, worked, { only: ['b'] })], worked, 'other'],
  ['a stretch no snapshot covers', [step(start, { tree: null, outputs: null })], worked, 'unknown']
])('%s', async (_name, steps, now, owner) => {
  const owners = await classifyChanges({ from: start, steps, now, paths: ['a'], diff })
  expect(owners.get('a')?.owner).toBe(owner)
})
