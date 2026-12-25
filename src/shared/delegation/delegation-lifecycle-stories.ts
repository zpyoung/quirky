// What every engine that runs delegated work has to do alike: steps, and the state after them. It
// knows no agent. Give `playLifecycleStory` a mapping that acts the steps out on one engine and
// reads its parent and child record back.

import type { ChildTasksView } from '../../packages/plugin-sdk/child-tasks'

export type LifecycleChild = {
  name: string
  /** A `monitor` only watches: it can't hold up, spend or change anything. */
  role: 'required' | 'monitor'
  /** It assesses the work of the others. */
  reviews?: true
}

export type LifecycleStep =
  /** The person lets the children run. Only in a story that `asksFirst`. */
  | { type: 'allow' }
  | { type: 'end'; child: string; outcome: 'succeeded' | 'failed' }
  /** Stops the parent, and waits until every program that has to stop is gone. */
  | { type: 'cancel' }
  /** Hands the parent the results. `refused` while it still waits for work. */
  | { type: 'deliver'; outcome: 'accepted' | 'refused' }

export type LifecycleState = {
  parent: ChildTasksView['state']
  result: ChildTasksView['completion']['result']
  waitsFor: string[]
  /** Children that are not over. */
  running: string[]
}

export type LifecycleStory = {
  id: 'required-reviewer' | 'detached-monitor' | 'permission-wait' | 'parent-cancel'
  title: string
  asksFirst?: boolean
  children: readonly LifecycleChild[]
  steps: readonly { step: LifecycleStep; after?: LifecycleState }[]
}

export type LifecycleMapping = {
  /** Starts every child. With `asksFirst`, a person has to allow it before any of them runs. */
  start(children: readonly LifecycleChild[], options: { asksFirst: boolean }): Promise<void>
  allow(): Promise<void>
  end(child: string, outcome: 'succeeded' | 'failed'): Promise<void>
  cancel(): Promise<void>
  /** Whether the parent has the results now. */
  deliver(): Promise<boolean>
  view(): Promise<ChildTasksView | null>
  /** The name of a child in the story, by its ID in the view. */
  nameOf(childId: string): string
}

const WORK: LifecycleChild = { name: 'work', role: 'required' }
const REVIEW: LifecycleChild = { name: 'review', role: 'required', reviews: true }
const WATCH: LifecycleChild = { name: 'watch', role: 'monitor' }
const worked = { type: 'end', child: 'work', outcome: 'succeeded' } as const
const reviewed = { type: 'end', child: 'review', outcome: 'succeeded' } as const
const accepted = { type: 'deliver', outcome: 'accepted' } as const
const refused = { type: 'deliver', outcome: 'refused' } as const
const closed = (result: LifecycleState['result'], running: string[] = []): LifecycleState => ({
  parent: 'closed',
  result,
  waitsFor: [],
  running
})

export const LIFECYCLE_STORIES: readonly LifecycleStory[] = [
  {
    id: 'required-reviewer',
    title: 'a required reviewer holds its parent open, and one that failed never counts as a pass',
    children: [WORK, REVIEW],
    steps: [
      { step: worked },
      {
        step: refused,
        after: { parent: 'open', result: null, waitsFor: ['review'], running: ['review'] }
      },
      { step: { type: 'end', child: 'review', outcome: 'failed' } },
      { step: accepted, after: closed('failed') }
    ]
  },
  {
    id: 'detached-monitor',
    title: 'a monitor holds up nobody and outlives its parent',
    children: [WORK, WATCH],
    steps: [
      { step: refused },
      { step: worked },
      { step: accepted, after: closed('succeeded', ['watch']) }
    ]
  },
  {
    id: 'permission-wait',
    title: 'children that wait for a person hold their parent open until they ran',
    asksFirst: true,
    children: [WORK, REVIEW],
    steps: [
      {
        step: refused,
        after: {
          parent: 'open',
          result: null,
          waitsFor: ['review', 'work'],
          running: ['review', 'work']
        }
      },
      { step: { type: 'allow' } },
      { step: worked },
      { step: refused },
      { step: reviewed },
      { step: accepted, after: closed('succeeded') }
    ]
  },
  {
    id: 'parent-cancel',
    title: 'a cancelled parent leaves nothing running and hands over what it has once',
    children: [WORK, REVIEW],
    steps: [
      { step: worked },
      {
        step: { type: 'cancel' },
        after: { parent: 'cancelling', result: 'cancelled', waitsFor: [], running: [] }
      },
      { step: accepted, after: closed('cancelled') }
    ]
  }
]

async function stateOf(mapping: LifecycleMapping): Promise<LifecycleState | null> {
  const view = await mapping.view()
  const names = (ids: readonly string[]): string[] =>
    [...new Set(ids.map((id) => mapping.nameOf(id)))].toSorted()
  return (
    view && {
      parent: view.state,
      result: view.completion.result,
      waitsFor: names(view.completion.blockers.map(({ childId }) => childId)),
      running: names(view.children.flatMap(({ id, state }) => (state === 'done' ? [] : [id])))
    }
  )
}

type Played = { step: LifecycleStep; state?: LifecycleState | null }

async function play(step: LifecycleStep, mapping: LifecycleMapping): Promise<LifecycleStep> {
  switch (step.type) {
    case 'allow':
      await mapping.allow()
      return step
    case 'end':
      await mapping.end(step.child, step.outcome)
      return step
    case 'cancel':
      await mapping.cancel()
      return step
    case 'deliver':
      return { type: 'deliver', outcome: (await mapping.deliver()) ? 'accepted' : 'refused' }
  }
}

/** Acts a story out. An engine that behaves gives `seen` equal to `expected`. */
export async function playLifecycleStory(
  { children, asksFirst = false, steps }: LifecycleStory,
  mapping: LifecycleMapping
): Promise<{ seen: Played[]; expected: Played[] }> {
  await mapping.start(children, { asksFirst })
  const seen: Played[] = []
  for (const { step, after } of steps) {
    const played = await play(step, mapping)
    seen.push({ step: played, ...(after ? { state: await stateOf(mapping) } : {}) })
  }
  return {
    seen,
    expected: steps.map(({ step, after }) => ({ step, ...(after ? { state: after } : {}) }))
  }
}
