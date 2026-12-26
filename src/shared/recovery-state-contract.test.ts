import { expect, it } from 'vitest'
import {
  describeChildTasks,
  foldChildTasks,
  type ChildTasksView,
  type ChildTaskTree
} from '../packages/plugin-sdk/child-tasks'
import { CHILD_TASK_FIXTURES } from '../packages/plugin-sdk/child-tasks-fixtures'
import {
  describeRecoveryState,
  judgeRecoveryAction,
  RECOVERY_LIMITS,
  RECOVERY_REFUSALS,
  recoveryItemsFromChildren,
  type RecoveryItemDraft
} from '../packages/plugin-sdk/recovery-state'
import {
  RECOVERY_JUDGEMENT_FIXTURES,
  RECOVERY_STATE_DRAFTS,
  RECOVERY_STATE_FIXTURES
} from '../packages/plugin-sdk/recovery-state-fixtures'
import { withoutHostPaths } from '../packages/plugin-sdk/paired-text'
import { BlockedOperationRefusalSchema } from './fork-heimdall/blocked-operation'

const NEW_REFUSALS = ['in-progress', 'recently-tried', 'lease-lost']

it.each(RECOVERY_JUDGEMENT_FIXTURES)('$name', ({ command, expected }) => {
  expect(judgeRecoveryAction(RECOVERY_STATE_FIXTURES.waiting, command)).toMatchObject(expected)
})

it('refuses with the names a blocked operation already uses', () => {
  const shared = RECOVERY_REFUSALS.filter((reason) => !NEW_REFUSALS.includes(reason))
  expect(BlockedOperationRefusalSchema.options).toEqual(expect.arrayContaining(shared))
})

it('uses the sender’s words for a cause it does not know', () => {
  const texts = RECOVERY_STATE_FIXTURES.waiting.items.map(({ text }) => text)
  expect(texts).toContain('A check is waiting for its provider.')
  expect(texts).toContain('This work is waiting.')
})

it('takes only an action that another tool carries out as available', () => {
  const [item] = RECOVERY_STATE_DRAFTS.waiting.items
  const actionsOf = (blocked: RecoveryItemDraft['blocked']) =>
    describeRecoveryState({
      ...RECOVERY_STATE_DRAFTS.waiting,
      items: [{ ...item!, blocked }]
    }).items[0]!.actions.flatMap(({ action, available }) => (available ? [action] : []))

  expect(
    actionsOf({ reconcile: 'not-offered', cancel: 'use-loop-stop', retry: 'use-loop-resume' })
  ).toEqual(['inspect', 'cancel', 'retry'])
  expect(
    actionsOf({ reconcile: 'not-offered', cancel: 'run-ended', retry: 'answer-loop-decision' })
  ).toEqual(['inspect'])
})

it('stays within its limits and says how many items it left out', () => {
  const [item] = RECOVERY_STATE_DRAFTS.waiting.items
  const long = 'é'.repeat(5000)
  const draft = {
    ...RECOVERY_STATE_DRAFTS.waiting,
    items: Array.from({ length: 25 }, (_, index) => ({
      ...item,
      id: `item-${index}`,
      cause: 'from_a_newer_host',
      text: long,
      evidence: Array.from({ length: 12 }, () => ({
        kind: 'operation',
        id: long,
        state: 'available' as const
      }))
    }))
  }
  const state = describeRecoveryState(draft)

  expect(Buffer.byteLength(JSON.stringify(state))).toBeLessThanOrEqual(RECOVERY_LIMITS.bytes)
  expect(state.items.length).toBeGreaterThan(0)
  expect(state.items.length + state.omitted).toBe(25)
  expect(state.items[0].evidence).toHaveLength(RECOVERY_LIMITS.evidence)
  expect(state.items[0].text).toHaveLength(RECOVERY_LIMITS.textChars)
})

function childrenOf(name: string): ChildTasksView | null {
  const fixture = CHILD_TASK_FIXTURES.find((candidate) => candidate.name === name)
  const tree = fixture?.steps.reduce<ChildTaskTree | null>(
    (state, { event }) => foldChildTasks(state, event).tree,
    null
  )
  return tree ? describeChildTasks(tree) : null
}

it.each(CHILD_TASK_FIXTURES)('reports every child still in the way: $name', ({ name }) => {
  const view = childrenOf(name)
  if (!view) {
    throw new Error('The fixture has no children to describe')
  }
  const { items, requiredChildren } = recoveryItemsFromChildren(view)
  const { items: described } = describeRecoveryState({
    ...RECOVERY_STATE_DRAFTS.nothingWaiting,
    items
  })
  for (const { childId, attempt } of view.completion.blockers) {
    expect(described).toContainEqual(
      expect.objectContaining({ subject: { kind: 'child-task', id: childId }, attempt })
    )
  }
  // a child's own owner starts it again, so no reader here may.
  expect(
    described.flatMap(({ actions }) => actions).filter(({ available }) => available)
  ).toHaveLength(described.length)
  expect(described.map(({ text }) => text)).not.toContain('This work is waiting.')
  expect(requiredChildren).toMatchObject({ state: 'tracked' })
})

it('shortens a long workspace ID so that a paired device still gets none of its path', () => {
  const folders = `/Users/someone/clients/secret-merger/${'a'.repeat(100)}/${'b'.repeat(80)}/fix-parser`
  const [item] = RECOVERY_STATE_DRAFTS.waiting.items
  const state = describeRecoveryState({
    ...RECOVERY_STATE_DRAFTS.waiting,
    items: [{ ...item!, scope: { ...item!.scope, workspaceIds: [`worktree:repo::${folders}`] } }]
  })
  const id = state.items[0]!.scope.workspaceIds![0]!
  expect(id).toHaveLength(RECOVERY_LIMITS.idChars)
  expect(id).toMatch(/\/fix-parser$/)
  expect(withoutHostPaths(id)).toBe('worktree:repo::[redacted-path]')
})

it('counts children nobody can see as orphaned, and an unreadable tree as unknown', () => {
  const lost = CHILD_TASK_FIXTURES.map(({ name }) => childrenOf(name)).find((view) =>
    view?.completion.blockers.some(({ reason }) => reason === 'unverifiable')
  )
  expect(lost && recoveryItemsFromChildren(lost).orphanedChildren).toMatchObject({
    state: 'counted',
    value: lost?.completion.blockers.filter(({ reason }) => reason === 'unverifiable').length
  })
  expect(recoveryItemsFromChildren(null)).toEqual({
    items: [],
    requiredChildren: { state: 'unknown' },
    orphanedChildren: { state: 'unknown' }
  })
})
