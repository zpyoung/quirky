// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CitedPassages } from '@/components/chat/cards/cited-patch-lines'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { ShownReview } from '@/runtime/review-behavior-client'
import { openSystemExplorer } from '@/lib/open-system-explorer'
import type * as RuntimeRpc from '@/runtime/runtime-rpc-client'
import { useAppStore } from '@/store'
import type { BehaviorPassage } from '../../../../shared/behavior-review/behavior-review'
import { REVIEW_BEHAVIOR_RUNTIME_CAPABILITY } from '../../../../shared/source-control-runtime-capabilities'
import {
  passage,
  readyBehavior,
  readyWithRequirements,
  RETRY_FILE,
  retryChange
} from './behavior-review.test-fixture'
import { ReviewBehaviorColumn } from './ReviewBehaviorColumn'
import { ReviewBehaviorToggle } from './ReviewBehaviorToggle'
import { useBehaviorDisclosure } from './use-behavior-disclosure'
import { useReviewBehavior } from './use-review-behavior'

const host = vi.hoisted(() => ({
  capabilities: new Set<string>(),
  answer: (_method: string, _params: Record<string, unknown>): unknown => undefined,
  calls: [] as { method: string; params: Record<string, unknown> }[]
}))

vi.mock('@/runtime/runtime-rpc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeRpc>()),
  runtimeEnvironmentSupportsCapability: async (_id: string, capability: string) =>
    host.capabilities.has(capability),
  callRuntimeRpc: async (_target: unknown, method: string, params: Record<string, unknown>) => {
    host.calls.push({ method, params })
    return host.answer(method, params)
  }
}))

vi.mock('@/lib/open-system-explorer', () => ({ openSystemExplorer: vi.fn() }))

const BASE = 'a'.repeat(40)
const FIRST_HEAD = 'b'.repeat(40)
const PUSHED_HEAD = 'c'.repeat(40)
const treeOf = (commit: string) => commit.replaceAll(/./g, (digit) => (digit === 'a' ? '1' : digit))

const comparedHead = (params: Record<string, unknown>): string =>
  JSON.stringify(params).includes(PUSHED_HEAD) ? PUSHED_HEAD : FIRST_HEAD

const about = (head: string, behavior: unknown, moved = false) => ({
  version: 1,
  pinned: {
    provider: 'git',
    repoId: 'repo',
    workspaceId: 'wt',
    mode: 'merge-base',
    base: { commit: BASE, tree: treeOf(BASE) },
    head: { commit: head, tree: treeOf(head) }
  },
  moved,
  behavior
})

let subjects = 0
const initialAppState = useAppStore.getState()

beforeEach(() => {
  subjects += 1
  host.capabilities = new Set([REVIEW_BEHAVIOR_RUNTIME_CAPABILITY])
  host.calls = []
  host.answer = (method, params) =>
    method === 'git.reviewSource'
      ? { ok: true, firstLine: params.line, lines: ['while (tries < LIMIT) {'] }
      : about(comparedHead(params), readyBehavior())
})
afterEach(() => {
  cleanup()
  useAppStore.setState(initialAppState, true)
})

const reviewAt = (head: string): ShownReview => ({
  target: { kind: 'environment', environmentId: 'server' },
  subject: `review-${subjects}`,
  versions: {
    member: { workspaceId: 'wt' },
    provider: 'git',
    comparison: { mode: 'merge-base', base: BASE, head }
  },
  refs: { base: 'main', head: 'feature' }
})

function Viewer({
  review,
  revision,
  onShowInDiff,
  holds
}: {
  review: ShownReview
  revision: string
  onShowInDiff: (cited: CitedPassages) => void
  holds?: (passage: BehaviorPassage) => boolean
}): React.JSX.Element {
  const behavior = useReviewBehavior(review, revision)
  const { toggle, close } = useBehaviorDisclosure(behavior)
  return (
    <TooltipProvider>
      {behavior && <ReviewBehaviorToggle {...toggle} />}
      {behavior?.open && (
        <ReviewBehaviorColumn
          behavior={behavior}
          files={[{ path: RETRY_FILE }]}
          onShowInDiff={onShowInDiff}
          onClose={close}
          {...(holds ? { holds } : {})}
        />
      )}
    </TooltipProvider>
  )
}

function show(over: { holds?: (passage: BehaviorPassage) => boolean } = {}) {
  const onShowInDiff = vi.fn<(cited: CitedPassages) => void>()
  const first = reviewAt(FIRST_HEAD)
  const viewer = (review: ShownReview, revision: string) => (
    <Viewer review={review} revision={revision} onShowInDiff={onShowInDiff} {...over} />
  )
  const view = render(viewer(first, 'one'))
  return {
    onShowInDiff,
    refsChanged: () => view.rerender(viewer(first, 'two')),
    push: () => view.rerender(viewer(reviewAt(PUSHED_HEAD), 'two'))
  }
}

const reads = () => host.calls.filter(({ method }) => method === 'git.reviewBehavior')
const button = (name: string) => screen.getByRole('button', { name })
const open = async () =>
  fireEvent.click(await screen.findByRole('button', { name: 'Behavior', expanded: false }))
const settle = () =>
  act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 20)
    })
  })

const LIMIT = 'Show change: Retry limit changed, load in src/retry.ts'
const DELAY = 'Show change: Retry delay changed, load in src/retry.ts'
const OTHER = 'Show change: Limit changed, save in src/save.ts'

const threeChanges = () =>
  readyBehavior(
    [
      retryChange(),
      retryChange({
        id: 'c2',
        kind: 'limit_changed',
        capability: { path: 'src/save.ts', symbol: 'save' },
        before: null,
        after: { limit: null, conditions: [], passages: [passage('after', 'src/save.ts', 5)] }
      }),
      retryChange({
        id: 'c3',
        kind: 'retry_delay_changed',
        before: null,
        after: { limit: null, conditions: [], passages: [passage('after', RETRY_FILE, 30)] }
      })
    ],
    { omitted: 4 }
  )

it('offers nothing on a host that is too old or has no analyzer for this reader', async () => {
  host.capabilities.clear()
  show()
  await settle()
  expect(host.calls).toEqual([])
  expect(screen.queryByRole('button')).toBeNull()
  cleanup()

  host.capabilities.add(REVIEW_BEHAVIOR_RUNTIME_CAPABILITY)
  host.answer = () => ({
    version: 1,
    pinned: null,
    moved: false,
    behavior: { state: 'unavailable', reason: 'not-enabled' }
  })
  show()
  await waitFor(() => expect(reads()).toHaveLength(1))
  await settle()
  expect(screen.queryByRole('button')).toBeNull()
})

it('has the host compare only once the reader opens the list', async () => {
  host.answer = (_method, params) =>
    about(FIRST_HEAD, params.start === true ? readyBehavior() : { state: 'idle' })
  show()
  await screen.findByRole('button', { name: 'Behavior' })
  expect(reads().map(({ params }) => params.start)).toEqual([false])

  await open()

  expect(await screen.findByRole('button', { name: LIMIT })).toBeInTheDocument()
  expect(reads().map(({ params }) => params.start)).toEqual([false, true])
  fireEvent.click(button('Close behavioral changes'))
  expect(screen.queryByRole('complementary')).toBeNull()
  expect(button('Behavior')).toHaveFocus()
})

it('groups changes by the code they affect and steps through them in that order', async () => {
  host.answer = () => about(FIRST_HEAD, threeChanges())
  const { onShowInDiff } = show()
  await open()
  const group = await screen.findByRole('list', { name: 'load in src/retry.ts' })
  expect(within(group).getAllByRole('button', { name: /^Show change/ })).toHaveLength(2)
  expect(screen.getByText('7 behavioral changes')).toBeInTheDocument()
  expect(screen.getByText('4 more changes aren’t listed.')).toBeInTheDocument()

  const current = () =>
    within(screen.getByRole('listitem', { current: true })).getByRole('button', {
      name: /^Show change/
    })
  const next = button('Next change')
  next.focus()
  for (const name of [LIMIT, DELAY, OTHER, LIMIT]) {
    fireEvent.click(next)
    expect(current()).toHaveAccessibleName(name)
  }
  fireEvent.click(button('Previous change'))
  expect(current()).toHaveAccessibleName(OTHER)

  expect(next).toHaveFocus()
  expect(screen.getByText('Showing src/save.ts, line 5')).toBeInTheDocument()
  expect(onShowInDiff.mock.calls.map(([{ path, passages }]) => [path, passages.length])).toEqual([
    [RETRY_FILE, 2],
    [RETRY_FILE, 1],
    [RETRY_FILE, 2]
  ])
  expect(await screen.findByText('Source after: src/save.ts')).toBeInTheDocument()
})

it('shows old lines on their own where the diff has another old version', async () => {
  host.answer = (method, params) =>
    method === 'git.reviewSource'
      ? { ok: true, firstLine: params.line, lines: ['retry(3)'] }
      : about(FIRST_HEAD, readyBehavior([retryChange({ after: null })]))
  const { onShowInDiff } = show({ holds: ({ side }) => side === 'after' })
  await open()
  fireEvent.click(await screen.findByRole('button', { name: LIMIT }))
  expect(await screen.findByText('retry(3)')).toBeInTheDocument()
  expect(onShowInDiff).not.toHaveBeenCalled()
})

it('never puts an answer that was on its way when the branch moved on the new head', async () => {
  let answerFirst = (_reply: unknown): void => {}
  host.answer = (_method, params) =>
    comparedHead(params) === FIRST_HEAD
      ? params.start === true
        ? new Promise((resolve) => {
            answerFirst = resolve
          })
        : about(FIRST_HEAD, { state: 'idle' })
      : about(PUSHED_HEAD, { state: 'building', phase: 'after', done: 1, total: 3 })
  const { push } = show()
  await open()
  await waitFor(() => expect(reads().some(({ params }) => params.start === true)).toBe(true))

  push()
  expect(await screen.findByText('Comparing behavior, 1 of 3 files')).toBeInTheDocument()
  answerFirst(about(FIRST_HEAD, readyBehavior()))
  await settle()

  expect(screen.queryByRole('button', { name: LIMIT })).toBeNull()
  expect(screen.queryByText('Earlier comparison')).toBeNull()
})

it('drops an answer that names another head than the one it was asked about', async () => {
  host.answer = () => about(PUSHED_HEAD, readyBehavior())
  show()
  await waitFor(() => expect(reads()).toHaveLength(1))
  await settle()
  expect(screen.queryByRole('button')).toBeNull()
})

it('keeps the comparison from before a push as out of date, and compares again on request', async () => {
  const { push, onShowInDiff } = show()
  await open()
  await screen.findByRole('button', { name: LIMIT })
  host.answer = (method, params) =>
    method === 'git.reviewSource'
      ? { ok: true, firstLine: params.line, lines: ['old source'] }
      : about(comparedHead(params), params.start === true ? readyBehavior([]) : { state: 'idle' })

  push()

  const earlier = await screen.findByRole('region', { name: 'Earlier comparison' })
  expect(earlier).toHaveTextContent('Out of date. It compared aaaaaaa with bbbbbbb')
  await screen.findByRole('button', { name: 'Check behavior' })
  expect(reads().at(-1)?.params.start).toBe(false)

  fireEvent.click(within(earlier).getByRole('button', { name: LIMIT }))
  expect(await within(earlier).findByText('old source')).toBeInTheDocument()
  expect(onShowInDiff).not.toHaveBeenCalled()
  const source = host.calls.find(({ method }) => method === 'git.reviewSource')
  expect(source?.params.comparison).toEqual({ mode: 'merge-base', base: BASE, head: FIRST_HEAD })

  fireEvent.click(button('Check behavior'))
  expect(await screen.findByText(/^No behavioral changes were found/)).toBeInTheDocument()
  expect(screen.getByRole('region', { name: 'Earlier comparison' })).toBeInTheDocument()
})

it('keeps the warning about a moved branch when an older read answers late', async () => {
  const answers: ((reply: unknown) => void)[] = []
  host.answer = () => new Promise((resolve) => answers.push(resolve))
  const { refsChanged } = show()
  await waitFor(() => expect(answers).toHaveLength(1))
  refsChanged()
  await waitFor(() => expect(answers).toHaveLength(2))

  answers[1]!(about(FIRST_HEAD, readyBehavior(), true))
  await open()
  await waitFor(() => expect(answers).toHaveLength(3))
  answers[2]!(about(FIRST_HEAD, readyBehavior(), true))
  expect(await screen.findByRole('status')).toHaveTextContent('The branch has changed since.')
  answers[0]!(about(FIRST_HEAD, readyBehavior(), false))
  await settle()

  expect(screen.getByRole('status')).toHaveTextContent('The branch has changed since.')
})

it('asks again after a reconnect and takes the list away once access is gone', async () => {
  const connected = (hostContactEpoch: number) =>
    act(() =>
      useAppStore.setState({
        runtimeStatusByEnvironmentId: new Map([
          ['server', { status: null, checkedAt: hostContactEpoch, hostContactEpoch }]
        ])
      })
    )
  connected(1)
  show()
  await open()
  await screen.findByRole('button', { name: LIMIT })
  host.answer = () => ({
    version: 1,
    pinned: null,
    moved: false,
    behavior: { state: 'unavailable', reason: 'not-enabled' }
  })

  connected(2)

  await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull())
  expect(screen.queryByRole('button')).toBeNull()
})

it('leads to the explorer of the host that compared, only when that host names a place', async () => {
  vi.mocked(openSystemExplorer).mockReset().mockResolvedValue(true)
  show()
  await open()
  await screen.findByRole('button', { name: LIMIT })
  expect(screen.queryByRole('button', { name: 'Show in System Explorer' })).toBeNull()
  cleanup()

  subjects += 1
  const explorer = { projectKey: 'project:app', resourceId: `context:${'a'.repeat(32)}` }
  host.answer = () => about(FIRST_HEAD, { ...readyBehavior(), explorer })
  show()
  await open()
  fireEvent.click(await screen.findByRole('button', { name: 'Show in System Explorer' }))
  expect(openSystemExplorer).toHaveBeenCalledWith(
    { kind: 'environment', environmentId: 'server' },
    explorer
  )
})

it('explains a comparison that could not run and lets the reader try again', async () => {
  host.answer = () => about(FIRST_HEAD, { state: 'unavailable', reason: 'failed' })
  show()
  await open()
  expect(await screen.findByText('Couldn’t compare behavior.')).toBeInTheDocument()
  host.answer = () => about(FIRST_HEAD, readyBehavior())
  fireEvent.click(button('Check again'))
  expect(await screen.findByRole('button', { name: LIMIT })).toBeInTheDocument()
  expect(reads().at(-1)?.params.retry).toBe(true)
})

it('leaves out sides that say nothing and gives each reason once', async () => {
  const silent = { conditions: [], passages: [passage('before', RETRY_FILE, 12)] }
  const unexplained = retryChange({
    kind: 'code_changed',
    before: silent,
    after: silent,
    unknowns: [{ reason: 'unmodeled_code' }, { reason: 'unmodeled_code' }]
  })
  host.answer = (_method, params) => about(comparedHead(params), readyBehavior([unexplained]))
  show()
  await open()
  expect(await screen.findByText('Some of this code wasn’t analyzed')).toBeVisible()
  expect(screen.queryByText('Before')).toBeNull()
  expect(screen.queryByText('After')).toBeNull()
})

const requirements = () =>
  screen.findByRole('button', { name: 'Requirements near these changes: 1' })
const NOT_VERIFIED =
  /^R4 \(SC-3 “Keep a later edit”\): Linked code changed here \(Early exit removed in undoFile\)\. Not verified\. An independent review said “Verified”\. The files that the review looked at changed\.$/

it('tells on request which requirements lost their pass, and only while the host can say so', async () => {
  const connected = (hostContactEpoch: number) =>
    act(() =>
      useAppStore.setState({
        runtimeStatusByEnvironmentId: new Map([
          ['server', { status: null, checkedAt: hostContactEpoch, hostContactEpoch }]
        ])
      })
    )
  connected(1)
  host.answer = () => about(FIRST_HEAD, readyWithRequirements())
  show()
  await open()
  const toggle = await requirements()
  expect(screen.queryByText(NOT_VERIFIED)).toBeNull()
  fireEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByText(NOT_VERIFIED)).toBeInTheDocument()
  expect(
    screen.getByText('Other requirements: 1 not met or partly met, 2 not verified.')
  ).toBeInTheDocument()

  host.answer = () => Promise.reject(new Error('disconnected'))
  connected(2)
  await waitFor(() => expect(screen.queryByText(NOT_VERIFIED)).toBeNull())
  expect(button(LIMIT)).toBeInTheDocument()
})

it('says beside the requirements what a recorded run of one version shows', async () => {
  const { requirements: results, ...ready } = readyWithRequirements()
  const observed = {
    text: 'Told by the host.',
    findings: [
      {
        scenarioId: 'SC-1',
        title: 'A prompt is sent once',
        symbol: 'sendAgentPrompt',
        run: 'ci-4821',
        environment: 'ci',
        side: 'after',
        completions: 2
      }
    ],
    omitted: 0,
    notCompared: 2,
    missingCommit: '9c8b7a6'
  }
  host.answer = () =>
    about(FIRST_HEAD, { ...ready, requirements: Object.assign({ observed }, results) })
  show()
  await open()
  const toggle = await requirements()
  expect(screen.queryByText(/^Recorded run/)).toBeNull()
  fireEvent.click(toggle)
  expect(
    screen.getByText(
      'Recorded run ci-4821 (ci) says it used the new version. In it, sendAgentPrompt completed 2 times for one operation; the spans don’t show whether each one had the effect. SC-1 “A prompt is sent once” expects once. This is one occurrence, not a verdict.'
    )
  ).toBeInTheDocument()
  expect(
    screen.getByText('2 recorded runs couldn’t be compared: commit 9c8b7a6 isn’t indexed.')
  ).toBeInTheDocument()
})

it('keeps no verdict with the comparison from before a push', async () => {
  host.answer = (_method, params) => about(comparedHead(params), readyWithRequirements())
  const { push } = show()
  await open()
  await requirements()
  host.answer = (_method, params) => about(comparedHead(params), { state: 'idle' })
  push()
  const earlier = await screen.findByRole('region', { name: 'Earlier comparison' })
  expect(within(earlier).getByRole('button', { name: LIMIT })).toBeInTheDocument()
  expect(within(earlier).queryByText(/^Requirements/)).toBeNull()
})
